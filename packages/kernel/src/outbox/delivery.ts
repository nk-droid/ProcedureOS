import { performance } from 'node:perf_hooks';
import { DomainEventEnvelope, sha256Canonical } from '@procedureos/contracts';
import type {
  AuditEventInput,
  CatalogedEventType,
  CommandEnvelope,
  CorrelationId,
  DomainEvent,
  EventRegistry,
  ExpectedRevision,
  IdGenerator,
  Instant,
  JobBackoff,
  JobSpec,
  PrefixedId,
  TenantId,
  TrustedContext,
  Tx,
} from '@procedureos/contracts';
import type { z } from 'zod';
import type { KernelAuditWriter } from '../audit/writer.js';
import { txClient, withKernelTx } from '../db/tx.js';
import type { Database } from '../db/tx.js';
import { KernelInvariantError } from '../errors/invariant.js';
import { PermanentError } from '../errors/permanent-error.js';
import { EMPTY_FLAG_SNAPSHOT } from '../flags/snapshot.js';
import { InboundLedger } from '../inbound/ledger.js';
import type { InboundOrdering } from '../inbound/ledger.js';
import { DEFAULT_JOB_BACKOFF } from '../jobs/backoff.js';
import { defineTask } from '../jobs/define-task.js';
import type { DeadLetterItem, TaskDefinition, TenantJobContext } from '../jobs/define-task.js';
import type { KernelJobScheduler } from '../jobs/scheduler.js';
import type { CommandBus, CommandOutcome } from '../pipeline/command-bus.js';
import { openHandlerContext } from '../pipeline/handler-context.js';
import type { HandlerEvent } from '../pipeline/handler-context.js';
import { inSpan } from '../telemetry/tracing.js';
import type { KernelSpan } from '../telemetry/tracing.js';
import {
  DeliveryJobPayload,
  SubscriptionDefinitionError,
  defineSubscription,
} from './subscriptions.js';
import type { Subscription, SubscriptionOrdering } from './subscriptions.js';
import { KernelOutboxWriter } from './writer.js';

/**
 * Event consumers and the delivery task (S02 design §4.2, §5.8; S02-DR-082–084, NFR-REL-003,
 * INV-08). A module declares a consumer with {@link subscribe}; the outbox publisher adds one
 * `pos.event.deliver` job per committed event and consumer, and the task delivers it in one
 * tenant transaction: it reads the event, records it in the inbound ledger (a redelivery is a
 * duplicate and stops there), skips a stale revision for `REVISION_MONOTONIC` consumers, runs the
 * handler and writes what the handler emitted, scheduled or dispatched. Effects on ProcedureOS
 * state are therefore exactly-once per (consumer, event); delivery itself is at-least-once, so a
 * consumer that reaches an external system records an intent first and uses idempotency keys
 * (S02-DR-084).
 */

/** The delivery task every consumer's jobs run (S02 design §5.7). */
export const DELIVERY_TASK = 'pos.event.deliver';
/** Logical attempts of a delivery (S02-DR-082). */
export const DEFAULT_DELIVERY_MAX_ATTEMPTS = 12;
/** 2 s doubling up to 15 min, with full jitter (S02-DR-082). */
export const DEFAULT_DELIVERY_BACKOFF: JobBackoff = DEFAULT_JOB_BACKOFF;
export const DEFAULT_DELIVERY_TIMEOUT_MS = 30_000;

/**
 * The delivery task's payload: the publisher's {@link DeliveryJobPayload}, or a replay of a
 * dead-lettered delivery carrying the copy of the event its dead-letter item kept, for when the
 * outbox row is purged by then (S02 design §5.8).
 */
export const DeliveryTaskPayload = DeliveryJobPayload.extend({
  envelope: DomainEventEnvelope.optional(),
});
export type DeliveryTaskPayload = z.output<typeof DeliveryTaskPayload>;

/**
 * `original_payload` of an `EVENT_DELIVERY` dead-letter item: the job as scheduled and a copy of
 * the event, `null` when the delivery could not read it (purged, or another tenant's).
 */
export type DeliveryDeadLetterPayload = {
  readonly job: DeliveryJobPayload;
  readonly envelope: DomainEvent | null;
};

/** A command a consumer dispatches; the kernel adds the command ID and idempotency key. */
export type DeliveryCommand = {
  readonly command: string;
  readonly payload: Readonly<Record<string, unknown>>;
  readonly expected?: readonly ExpectedRevision[];
};

/**
 * What a consumer's handler may use (S02 design §4.2): the delivery's transaction and the effects
 * a command handler has, minus aggregate locks and authorization. Aggregate changes go through
 * {@link DeliveryContext.dispatch}; a module's own read models may be written through `tx`
 * (`moduleDb`). No external I/O: the handler runs inside the transaction.
 */
export type DeliveryContext = {
  readonly consumerKey: string;
  /** `SYSTEM_JOB` `evt:<consumerKey>:<eventId>` on `WORKER`; caused by the event. */
  readonly trusted: TrustedContext;
  /** The delivery's tenant transaction: the ledger row and every effect commit with it. */
  readonly tx: Tx;
  /** The attempt's clock reading; emitted events default to it. */
  readonly now: Instant;
  readonly ids: IdGenerator;
  /** Logical attempt of the delivery, from 1. */
  readonly attempt: number;
  /** Aborted at the delivery timeout and on worker shutdown. */
  readonly signal: AbortSignal;
  /** An event for the outbox, written when the handler returns. */
  emit(event: HandlerEvent): void;
  /** A job for the delivery's tenant, enqueued when the handler returns. */
  schedule(job: JobSpec): void;
  /** A module audit row, written when the handler returns. */
  audit(entry: AuditEventInput): void;
  /**
   * Runs a command in a savepoint of the delivery's transaction (joined mode, S02 design §5.3),
   * as the delivery's `SYSTEM_JOB`, with idempotency key `evt:<consumerKey>:<eventId>:<n>` for
   * the n-th dispatch. A rejection is rolled back to its savepoint and returned: the handler
   * decides whether to go on or to throw, which retries the whole delivery. Calls run one at a
   * time, in call order.
   */
  dispatch(command: DeliveryCommand): Promise<CommandOutcome>;
};

/** What a consumer declares; {@link subscribe} validates it. */
export type ConsumerSpec<E extends CatalogedEventType = CatalogedEventType> = {
  /** Unique across the process, e.g. `runtime-timers` (S02-DR-082). */
  readonly consumerKey: string;
  /** Event types from the S00 catalog; every registered schema version of each is delivered. */
  readonly eventTypes: readonly E[];
  readonly ordering: SubscriptionOrdering;
  /** Logical attempts; default 12. */
  readonly maxAttempts?: number;
  /** Default 2 s doubling up to 15 min. */
  readonly backoff?: JobBackoff;
  /** Per attempt; default 30 s. */
  readonly timeoutMs?: number;
  /** Runs inside the delivery's transaction; throwing rolls the delivery back for a retry. */
  handler(ctx: DeliveryContext, event: DomainEvent<E>): Promise<void>;
};

/** A validated consumer: its subscription for the publisher and its handler. Frozen. */
export type EventConsumer = {
  readonly subscription: Subscription;
  handler(ctx: DeliveryContext, event: DomainEvent): Promise<void>;
};

/**
 * Declares an event consumer (S02-DR-082) delivered by {@link DELIVERY_TASK}. Throws
 * `SubscriptionDefinitionError` for an invalid key, ordering, event type or override, or a
 * missing handler.
 */
export function subscribe<E extends CatalogedEventType>(spec: ConsumerSpec<E>): EventConsumer {
  const subscription = defineSubscription({
    consumerKey: spec.consumerKey,
    eventTypes: spec.eventTypes,
    ordering: spec.ordering,
    task: DELIVERY_TASK,
    ...(spec.maxAttempts === undefined ? {} : { maxAttempts: spec.maxAttempts }),
    ...(spec.backoff === undefined ? {} : { backoff: spec.backoff }),
    ...(spec.timeoutMs === undefined ? {} : { timeoutMs: spec.timeoutMs }),
  });
  if (typeof spec.handler !== 'function') {
    throw new SubscriptionDefinitionError(spec.consumerKey, 'handler must be a function');
  }
  const handler = spec.handler.bind(spec);
  return Object.freeze({
    subscription,
    // The delivery task hands over only events of the subscribed types.
    handler: (ctx: DeliveryContext, event: DomainEvent) => handler(ctx, event as DomainEvent<E>),
  });
}

/**
 * Every consumer of the process, by consumer key. Filled while composing the worker, then sealed;
 * the delivery task looks handlers up here and the publisher fans out to their subscriptions.
 */
export class ConsumerRegistry {
  readonly #consumers = new Map<string, EventConsumer>();
  #sealed = false;

  register(consumer: EventConsumer): this {
    const key = consumer.subscription.consumerKey;
    const fail = (problem: string) => new SubscriptionDefinitionError(key, problem);
    if (this.#sealed) throw fail('the registry is sealed');
    if (!Object.isFrozen(consumer) || consumer.subscription.task !== DELIVERY_TASK) {
      throw fail('use subscribe() to declare consumers');
    }
    if (this.#consumers.has(key)) throw fail('is already registered');
    this.#consumers.set(key, consumer);
    return this;
  }

  /** Ends registration; called once composition is complete. */
  seal(): this {
    this.#sealed = true;
    return this;
  }

  get sealed(): boolean {
    return this.#sealed;
  }

  get(consumerKey: string): EventConsumer | undefined {
    return this.#consumers.get(consumerKey);
  }

  /** Consumer keys in code-unit order. */
  keys(): readonly string[] {
    return Object.freeze([...this.#consumers.keys()].sort());
  }

  /** Every consumer's subscription, by consumer key, for the publisher's registry. */
  subscriptions(): readonly Subscription[] {
    return Object.freeze(
      this.keys().flatMap((key) => this.#consumers.get(key)?.subscription ?? []),
    );
  }
}

export const DELIVERY_RESULTS = ['PROCESSED', 'DUPLICATE', 'STALE', 'FAILED'] as const;
/**
 * `PROCESSED`: the handler ran and committed. `DUPLICATE`: the ledger already held the event for
 * the consumer. `STALE`: a `REVISION_MONOTONIC` consumer had processed that revision or a newer
 * one (`IGNORED_STALE`). `FAILED`: the attempt rolled back; the task wrapper retries or
 * dead-letters it.
 */
export type DeliveryResult = (typeof DELIVERY_RESULTS)[number];

/** One delivery attempt, after its transaction ended (S02 design §8). */
export type DeliveryOutcome = {
  readonly consumerKey: string;
  readonly eventId: PrefixedId<'obx'>;
  /** `null` when the attempt failed before the event was read. */
  readonly eventType: string | null;
  readonly tenantId: TenantId;
  readonly correlationId: CorrelationId;
  readonly attempt: number;
  readonly result: DeliveryResult;
  readonly durationMs: number;
  /** The event's aggregate revision, for `REVISION_MONOTONIC` consumers. */
  readonly revision?: number;
  /** `STALE`: the highest revision the consumer had processed. */
  readonly lastRevision?: number;
  /** `DUPLICATE`: deliveries the ledger counted, this one included. */
  readonly deliveryCount?: number;
  /** `FAILED`: the error's name; never its message. */
  readonly errorName?: string;
};

/** Telemetry; hooks only observe and must not throw. */
export type DeliveryHooks = {
  readonly onDelivered?: (outcome: DeliveryOutcome) => void;
  /** A violated invariant; `security` for a cross-tenant delivery (S02-AC-022). */
  readonly onInvariant?: (invariant: string, security: boolean) => void;
};

export type DeliveryTaskOptions = {
  /** For telling a purged event from another tenant's, outside the delivery's transaction. */
  readonly db: Database;
  /** Sealed. */
  readonly consumers: ConsumerRegistry;
  /** Definitions of the delivered events (consumer-side parsing) and of those handlers emit. */
  readonly events: EventRegistry;
  readonly audit: Pick<KernelAuditWriter, 'appendMany'>;
  /** Validates and enqueues the jobs handlers schedule. */
  readonly scheduler: Pick<KernelJobScheduler, 'prepare' | 'schedule'>;
  readonly ids: IdGenerator;
  /** Joined-mode dispatch; without it `dispatch` fails the delivery as a code defect. */
  readonly commands?: Pick<CommandBus, 'dispatch'>;
  readonly hooks?: DeliveryHooks;
};

const READ_EVENT = 'SELECT envelope FROM kernel.outbox_events WHERE id = $1';
const EVENT_TENANT = 'SELECT tenant_id FROM kernel.outbox_events WHERE id = $1';

/** Aggregate locks are not part of a delivery context. */
const NO_LOCKS = {
  lock: () =>
    Promise.reject(new KernelInvariantError('delivery.lock', 'deliveries do not lock aggregates')),
};

type Settled =
  | {
      readonly result: 'PROCESSED';
      readonly event: DomainEvent;
      readonly revision?: number;
    }
  | {
      readonly result: 'STALE';
      readonly event: DomainEvent;
      readonly revision: number;
      readonly lastRevision: number;
    }
  | { readonly result: 'DUPLICATE'; readonly event: DomainEvent; readonly deliveryCount: number }
  /** The event is not visible to the delivery's tenant and the job carries no copy. */
  | { readonly result: 'MISSING' };

/**
 * The `pos.event.deliver` task over `options.consumers` (S02-DR-083). Throws
 * `KernelInvariantError` for an open consumer registry and `SubscriptionDefinitionError` for a
 * consumer of an event type with no registered definition.
 */
export function deliveryTask(
  options: DeliveryTaskOptions,
): TaskDefinition<typeof DeliveryTaskPayload, 'TENANT'> {
  const { consumers, events } = options;
  if (!consumers.sealed) {
    throw new KernelInvariantError('delivery.consumers_open', 'seal the consumer registry first');
  }
  const registered = new Set([...events.values()].map((definition) => definition.type));
  for (const subscription of consumers.subscriptions()) {
    const missing = subscription.eventTypes.find((type) => !registered.has(type));
    if (missing !== undefined) {
      throw new SubscriptionDefinitionError(
        subscription.consumerKey,
        `${missing} has no event definition to parse it with`,
      );
    }
  }
  const delivery = new Delivery(options);
  return defineTask({
    key: DELIVERY_TASK,
    payload: DeliveryTaskPayload,
    scope: 'TENANT',
    maxAttempts: DEFAULT_DELIVERY_MAX_ATTEMPTS,
    backoff: DEFAULT_DELIVERY_BACKOFF,
    timeoutMs: DEFAULT_DELIVERY_TIMEOUT_MS,
    handler: (ctx, payload) => delivery.deliver(ctx, payload),
    deadLetterItem: (tx, item) => delivery.deadLetterItem(tx, item),
  });
}

class Delivery {
  readonly #options: DeliveryTaskOptions;
  readonly #ledger: InboundLedger;
  readonly #outbox: KernelOutboxWriter;

  constructor(options: DeliveryTaskOptions) {
    this.#options = options;
    this.#ledger = new InboundLedger({ ids: options.ids });
    this.#outbox = new KernelOutboxWriter({ ids: options.ids, events: options.events });
  }

  async deliver(ctx: TenantJobContext, payload: DeliveryTaskPayload): Promise<void> {
    await inSpan(
      'pos.event.deliver',
      {
        attributes: {
          'pos.consumer': payload.consumerKey,
          'pos.correlation_id': ctx.correlationId,
        },
      },
      (span) => this.#deliver(ctx, payload, span),
    );
  }

  async #deliver(
    ctx: TenantJobContext,
    payload: DeliveryTaskPayload,
    span: KernelSpan,
  ): Promise<void> {
    const started = performance.now();
    const base = {
      consumerKey: payload.consumerKey,
      eventId: payload.eventId,
      tenantId: ctx.tenantId,
      correlationId: ctx.correlationId,
      attempt: ctx.attempt,
    };
    const report = (outcome: Omit<DeliveryOutcome, keyof typeof base | 'durationMs'>) => {
      const durationMs = Math.round(performance.now() - started);
      span.set({
        'pos.result': outcome.result,
        'pos.duplicate': outcome.result === 'DUPLICATE',
        ...(outcome.eventType === null ? {} : { 'pos.event_type': outcome.eventType }),
      });
      this.#hook(() => this.#options.hooks?.onDelivered?.({ ...base, durationMs, ...outcome }));
    };
    let settled: Settled;
    try {
      const consumer = this.#options.consumers.get(payload.consumerKey);
      if (consumer === undefined) {
        throw this.#invariant(
          'delivery.unknown_consumer',
          `${payload.consumerKey} is not registered`,
        );
      }
      settled = await ctx.withTenantTx((tx) => this.#attempt(ctx, tx, consumer, payload));
      if (settled.result === 'MISSING') await this.#missing(payload.eventId, ctx.tenantId);
    } catch (error) {
      report({
        eventType: null,
        result: 'FAILED',
        errorName: error instanceof Error ? error.name : typeof error,
      });
      throw error;
    }
    switch (settled.result) {
      case 'PROCESSED':
        report({
          eventType: settled.event.eventType,
          result: 'PROCESSED',
          ...(settled.revision === undefined ? {} : { revision: settled.revision }),
        });
        return;
      case 'STALE':
        report({
          eventType: settled.event.eventType,
          result: 'STALE',
          revision: settled.revision,
          lastRevision: settled.lastRevision,
        });
        return;
      case 'DUPLICATE':
        report({
          eventType: settled.event.eventType,
          result: 'DUPLICATE',
          deliveryCount: settled.deliveryCount,
        });
        return;
      case 'MISSING':
        return;
    }
  }

  /**
   * The `EVENT_DELIVERY` item of a dead-lettered delivery, with a copy of the event as the
   * delivery's tenant sees it, so a replay works after the outbox row is purged.
   */
  async deadLetterItem(tx: Tx, item: DeadLetterItem): Promise<DeadLetterItem> {
    const parsed = DeliveryTaskPayload.safeParse(item.payload);
    if (!parsed.success) return item;
    const { eventId, consumerKey } = parsed.data;
    const copy = parsed.data.envelope ?? (await readEvent(tx, eventId));
    const envelope = DomainEventEnvelope.safeParse(copy);
    const payload: DeliveryDeadLetterPayload = {
      job: { eventId, consumerKey },
      envelope: envelope.success ? (envelope.data as DomainEvent) : null,
    };
    return {
      ...item,
      sourceKind: 'EVENT_DELIVERY',
      consumerKey,
      outboxEventId: eventId,
      payload,
      ...(envelope.success ? { dataOrigin: envelope.data.dataOrigin } : {}),
    };
  }

  /** One attempt inside the delivery's tenant transaction. */
  async #attempt(
    ctx: TenantJobContext,
    tx: Tx,
    consumer: EventConsumer,
    payload: DeliveryTaskPayload,
  ): Promise<Settled> {
    const { consumerKey, ordering } = consumer.subscription;
    const raw = (await readEvent(tx, payload.eventId)) ?? payload.envelope;
    if (raw === undefined) return { result: 'MISSING' };
    const event = this.#parse(ctx, consumer.subscription, payload.eventId, raw);
    const key: InboundOrdering | undefined = orderingOf(ordering, event);
    const claim = await this.#ledger.receive(tx, {
      source: 'INTERNAL_EVENT',
      consumerKey,
      dedupeKey: event.eventId,
      eventKind: `${event.eventType}@${event.schemaVersion}`,
      status: 'PROCESSING',
      ...(key === undefined ? {} : { ordering: key }),
      sourceOccurredAt: event.occurredAt,
      payloadHash: sha256Canonical(raw),
      correlationId: event.correlationId,
      dataOrigin: event.dataOrigin,
    });
    if (claim.duplicate) {
      return { result: 'DUPLICATE', event, deliveryCount: claim.deliveryCount };
    }
    if (key !== undefined) {
      await this.#ledger.lockOrdering(tx, consumerKey, key.key);
      const last = await this.#ledger.lastProcessedRevision(tx, consumerKey, key.key);
      if (last !== null && key.revision <= last) {
        await this.#ledger.settle(tx, claim.id, 'IGNORED_STALE');
        return { result: 'STALE', event, revision: key.revision, lastRevision: last };
      }
    }
    await this.#handle(ctx, tx, consumer, event);
    await this.#ledger.settle(tx, claim.id, 'PROCESSED');
    return { result: 'PROCESSED', event, ...(key === undefined ? {} : { revision: key.revision }) };
  }

  /** The stored event as its registered definition reads it; anything else is a code defect. */
  #parse(
    ctx: TenantJobContext,
    subscription: Subscription,
    eventId: PrefixedId<'obx'>,
    raw: unknown,
  ): DomainEvent {
    const routed = DomainEventEnvelope.safeParse(raw);
    if (!routed.success) {
      throw this.#invariant('delivery.invalid_envelope', `${eventId} is not an event envelope`);
    }
    const { eventType, schemaVersion, tenantId } = routed.data;
    if (routed.data.eventId !== eventId) {
      throw this.#invariant('delivery.event_mismatch', `the copy of ${eventId} is another event`);
    }
    // RLS already hides other tenants' rows; a copy carried by a replay is checked here.
    if (tenantId !== ctx.tenantId) {
      throw this.#invariant(
        'delivery.tenant_mismatch',
        `${eventId} belongs to another tenant`,
        true,
      );
    }
    if (!subscription.eventTypes.includes(eventType)) {
      throw this.#invariant(
        'delivery.unsubscribed_event',
        `${subscription.consumerKey} does not consume ${eventType}`,
      );
    }
    const key = `${eventType}@${schemaVersion}`;
    const definition = this.#options.events.get(key);
    if (definition === undefined) {
      throw this.#invariant('delivery.unknown_event', `${key} is not a registered event`);
    }
    try {
      return definition.parse(raw);
    } catch (cause) {
      throw new KernelInvariantError('delivery.invalid_event', `${key} does not match`, { cause });
    }
  }

  /** Runs the handler with its context, then writes what it collected, in `tx`. */
  async #handle(
    ctx: TenantJobContext,
    tx: Tx,
    consumer: EventConsumer,
    event: DomainEvent,
  ): Promise<void> {
    const { consumerKey } = consumer.subscription;
    const { audit, scheduler, ids, commands } = this.#options;
    const scope = openHandlerContext({
      command: { name: consumerKey, permission: undefined, controlled: false },
      trusted: ctx.trusted,
      tx,
      now: ctx.now,
      ids,
      flags: EMPTY_FLAG_SNAPSHOT,
      signal: ctx.signal,
      authz: null,
      locked: new Map(),
      locks: NO_LOCKS,
      events: this.#options.events,
      jobs: scheduler,
    });
    const collect = scope.context;
    let dispatched = 0;
    let queue: Promise<unknown> = Promise.resolve();
    const dispatchOne = async (command: DeliveryCommand): Promise<CommandOutcome> => {
      if (commands === undefined) {
        throw this.#invariant('delivery.no_command_bus', 'no command bus is bound for deliveries');
      }
      dispatched += 1;
      const envelope: CommandEnvelope = {
        command: command.command,
        schemaVersion: '1',
        // A bare ULID: command IDs carry no prefix.
        commandId: ids.next('cor').slice('cor_'.length),
        idempotencyKey: `evt:${consumerKey}:${event.eventId}:${String(dispatched)}`,
        payload: { ...command.payload },
        ...(command.expected === undefined ? {} : { expected: [...command.expected] }),
      };
      return commands.dispatch(ctx.trusted, envelope, { tx, signal: ctx.signal });
    };
    const context: DeliveryContext = {
      consumerKey,
      trusted: ctx.trusted,
      tx,
      now: ctx.now,
      ids,
      attempt: ctx.attempt,
      signal: ctx.signal,
      emit: (emitted) => {
        collect.emit(emitted);
      },
      schedule: (job) => {
        collect.schedule(job);
      },
      audit: (entry) => {
        collect.audit(entry);
      },
      dispatch: (command) => {
        // Savepoints nest on one connection: dispatches run one after another.
        const next = queue.then(() => dispatchOne(command));
        queue = next.catch(() => undefined);
        return next;
      },
    };
    try {
      await consumer.handler(context, event);
      await queue;
    } finally {
      scope.close();
    }
    const collected = scope.effects;
    if (collected.audits.length > 0) {
      await audit.appendMany(tx, collected.audits, { occurredAt: ctx.now });
    }
    if (collected.events.length > 0) await this.#outbox.enqueueMany(tx, collected.events);
    for (const { job } of collected.jobs) await scheduler.schedule(tx, job);
  }

  /**
   * Why an event is invisible to the delivery's tenant (S02 design §5.8): another tenant's row is
   * a cross-tenant job, a code defect (S02-AC-022); no row at all means it was purged and the job
   * carries no copy. Either way the delivery is dead-lettered.
   */
  async #missing(eventId: PrefixedId<'obx'>, tenantId: TenantId): Promise<never> {
    const { rows } = await withKernelTx(this.#options.db, (tx) =>
      txClient(tx).query<{ tenant_id: TenantId }>(EVENT_TENANT, [eventId]),
    );
    const owner = rows[0]?.tenant_id;
    if (owner !== undefined && owner !== tenantId) {
      throw this.#invariant(
        'delivery.tenant_mismatch',
        `${eventId} belongs to another tenant`,
        true,
      );
    }
    throw new PermanentError('EVENT_PURGED', `${eventId} is no longer in the outbox`);
  }

  #invariant(invariant: string, message: string, security = false): KernelInvariantError {
    this.#hook(() => this.#options.hooks?.onInvariant?.(invariant, security));
    return new KernelInvariantError(invariant, message);
  }

  /** Telemetry must never fail a delivery. */
  #hook(fn: () => void): void {
    try {
      fn();
    } catch {
      // Ignored: hooks only observe.
    }
  }
}

/** The stored envelope of `eventId` as the transaction's tenant sees it; `undefined` if none. */
async function readEvent(tx: Tx, eventId: string): Promise<unknown> {
  const { rows } = await txClient(tx).query<{ envelope: unknown }>(READ_EVENT, [eventId]);
  return rows[0]?.envelope;
}

/** `REVISION_MONOTONIC` consumers order by the event's aggregate and its revision. */
function orderingOf(
  ordering: SubscriptionOrdering,
  event: DomainEvent,
): InboundOrdering | undefined {
  switch (ordering) {
    case 'NONE':
      return undefined;
    case 'REVISION_MONOTONIC':
      return {
        key: `${event.aggregate.type}:${event.aggregate.id}`,
        revision: event.aggregate.revision,
      };
  }
}
