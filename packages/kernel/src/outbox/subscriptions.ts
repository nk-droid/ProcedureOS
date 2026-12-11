import { crc32 } from 'node:zlib';
import { EVENT_TYPE_PATTERN, isCatalogedEventType, zId } from '@procedureos/contracts';
import type { JobBackoff, JobSpec, PrefixedId, TenantId } from '@procedureos/contracts';
import { z } from 'zod';
import { backoffProblem } from '../jobs/backoff.js';
import { TASK_KEY_PATTERN, maxAttemptsProblem, timeoutProblem } from '../jobs/define-task.js';
import type { TaskRegistry } from '../jobs/define-task.js';

/**
 * Event subscriptions (S02-DR-081, S02-DR-082, S02-DR-099): which consumers receive which event
 * types, and the delivery job the outbox publisher adds for each. A consumer declares itself once
 * with {@link defineSubscription}; the publisher fans every committed event out to the matching
 * subscriptions of a sealed {@link SubscriptionRegistry}. Delivery itself (inbound ledger, handler,
 * revision guard) is the delivery task's.
 */

export const SUBSCRIPTION_ORDERINGS = ['NONE', 'REVISION_MONOTONIC'] as const;
/**
 * `NONE`: the consumer is commutative. `REVISION_MONOTONIC`: deliveries for one partition key run
 * one at a time, in publication order, and stale revisions are skipped by the delivery task.
 */
export type SubscriptionOrdering = (typeof SUBSCRIPTION_ORDERINGS)[number];

/** S02-DR-082: lowercase letters, digits and `-`, 3 to 64 characters. */
export const CONSUMER_KEY_PATTERN = /^[a-z][a-z0-9-]{2,63}$/;

/** Named queues per `REVISION_MONOTONIC` consumer (DD-S02-05). */
export const ORDERED_QUEUE_SHARDS = 32;

/** What every delivery job carries; its tenant (`__pos.tenantId`) is the event's tenant. */
export const DeliveryJobPayload = z.strictObject({
  eventId: zId('obx'),
  consumerKey: z.string().max(64).regex(CONSUMER_KEY_PATTERN),
});
export type DeliveryJobPayload = z.output<typeof DeliveryJobPayload>;

/** What a consumer declares; {@link defineSubscription} validates it. */
export type SubscriptionSpec = {
  /** Unique across the process, e.g. `runtime-timers`. */
  readonly consumerKey: string;
  /** Event types from the S00 catalog; every schema version of each is delivered. */
  readonly eventTypes: readonly string[];
  readonly ordering: SubscriptionOrdering;
  /** The `TENANT` task that delivers one event; its payload is a {@link DeliveryJobPayload}. */
  readonly task: string;
  /** Per-consumer overrides of the delivery task's logical attempts, backoff and timeout. */
  readonly maxAttempts?: number;
  readonly backoff?: JobBackoff;
  readonly timeoutMs?: number;
};

/** A validated subscription: event types unique and sorted. Frozen. */
export type Subscription = {
  readonly consumerKey: string;
  readonly eventTypes: readonly string[];
  readonly ordering: SubscriptionOrdering;
  readonly task: string;
  readonly maxAttempts?: number;
  readonly backoff?: JobBackoff;
  readonly timeoutMs?: number;
};

/** A subscription is invalid; raised while composing the process. */
export class SubscriptionDefinitionError extends Error {
  readonly consumerKey: string;

  constructor(consumerKey: string, problem: string) {
    super(`subscription ${consumerKey}: ${problem}`);
    this.name = 'SubscriptionDefinitionError';
    this.consumerKey = consumerKey;
  }
}

/**
 * Declares a consumer once (S02-DR-082). Throws {@link SubscriptionDefinitionError} for an invalid
 * key, ordering, delivery task or override, and for event types that are empty, repeated or not in
 * the S00 event catalog.
 */
export function defineSubscription(spec: SubscriptionSpec): Subscription {
  const key = spec.consumerKey;
  const fail = (problem: string) => new SubscriptionDefinitionError(key, problem);
  if (typeof key !== 'string' || !CONSUMER_KEY_PATTERN.test(key)) {
    throw fail(
      'consumerKey must be 3 to 64 lowercase letters, digits or -, starting with a letter',
    );
  }
  if (!(SUBSCRIPTION_ORDERINGS as readonly string[]).includes(spec.ordering)) {
    throw fail('ordering must be NONE or REVISION_MONOTONIC');
  }
  if (
    typeof spec.task !== 'string' ||
    spec.task.length > 128 ||
    !TASK_KEY_PATTERN.test(spec.task)
  ) {
    throw fail('task must be a task key');
  }
  if (!Array.isArray(spec.eventTypes) || spec.eventTypes.length === 0) {
    throw fail('eventTypes must name at least one event type');
  }
  for (const type of spec.eventTypes) {
    if (typeof type !== 'string' || !EVENT_TYPE_PATTERN.test(type) || !isCatalogedEventType(type)) {
      throw fail(`${String(type)} is not an event type of the S00 catalog`);
    }
  }
  const eventTypes = [...new Set(spec.eventTypes)].sort();
  if (eventTypes.length !== spec.eventTypes.length) throw fail('eventTypes repeats a type');
  const { maxAttempts, backoff, timeoutMs } = spec;
  const problem =
    (maxAttempts === undefined ? null : maxAttemptsProblem(maxAttempts)) ??
    (backoff === undefined ? null : backoffProblem(backoff)) ??
    (timeoutMs === undefined ? null : timeoutProblem(timeoutMs));
  if (problem !== null) throw fail(problem);
  return Object.freeze({
    consumerKey: key,
    eventTypes: Object.freeze(eventTypes),
    ordering: spec.ordering,
    task: spec.task,
    ...(maxAttempts === undefined ? {} : { maxAttempts }),
    ...(backoff === undefined
      ? {}
      : { backoff: Object.freeze({ baseMs: backoff.baseMs, capMs: backoff.capMs }) }),
    ...(timeoutMs === undefined ? {} : { timeoutMs }),
  });
}

/** A valid event ID for probing delivery task schemas. */
const PROBE_EVENT_ID = 'obx_00000000000000000000000000';

/**
 * Every consumer the process knows (S02-DR-082). Filled while composing the process, then sealed;
 * the publisher looks subscriptions up by event type. Each instance fans out to the subscriptions
 * it was built with: a subscription added later receives only events published after it is
 * deployed (E-10).
 */
export class SubscriptionRegistry {
  readonly #subscriptions = new Map<string, Subscription>();
  readonly #byEventType = new Map<string, Subscription[]>();
  #sealed = false;

  register(subscription: Subscription): this {
    const key = subscription.consumerKey;
    if (this.#sealed) throw new SubscriptionDefinitionError(key, 'the registry is sealed');
    if (!Object.isFrozen(subscription)) {
      throw new SubscriptionDefinitionError(key, 'use defineSubscription() to declare consumers');
    }
    if (this.#subscriptions.has(key)) {
      throw new SubscriptionDefinitionError(key, 'is already registered');
    }
    this.#subscriptions.set(key, subscription);
    for (const type of subscription.eventTypes) {
      const matching = [...(this.#byEventType.get(type) ?? []), subscription];
      matching.sort((a, b) => (a.consumerKey < b.consumerKey ? -1 : 1));
      this.#byEventType.set(type, matching);
    }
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

  get(consumerKey: string): Subscription | undefined {
    return this.#subscriptions.get(consumerKey);
  }

  /** Consumer keys in code-unit order. */
  keys(): readonly string[] {
    return Object.freeze([...this.#subscriptions.keys()].sort());
  }

  subscriptions(): readonly Subscription[] {
    return Object.freeze(this.keys().flatMap((key) => this.#subscriptions.get(key) ?? []));
  }

  /** The subscriptions to `eventType`, by consumer key; empty when none (E-09). */
  matching(eventType: string): readonly Subscription[] {
    return this.#byEventType.get(eventType) ?? [];
  }

  /**
   * Checks that every delivery task is a registered `TENANT` task whose payload schema accepts a
   * {@link DeliveryJobPayload}; throws {@link SubscriptionDefinitionError} otherwise.
   */
  checkTasks(tasks: TaskRegistry): void {
    for (const subscription of this.subscriptions()) {
      const fail = (problem: string) =>
        new SubscriptionDefinitionError(subscription.consumerKey, problem);
      const task = tasks.get(subscription.task);
      if (task === undefined) throw fail(`${subscription.task} is not a registered task`);
      if (task.scope !== 'TENANT') throw fail(`${subscription.task} must be a TENANT task`);
      const probe: DeliveryJobPayload = {
        eventId: PROBE_EVENT_ID,
        consumerKey: subscription.consumerKey,
      };
      if (!task.payload.safeParse(probe).success) {
        throw fail(`${subscription.task} does not accept delivery payloads`);
      }
    }
  }
}

/** The delivery job key, `evt:<consumerKey>:<eventId>` (S02-DR-081); one job per pair. */
export function deliveryJobKey(consumerKey: string, eventId: string): string {
  return `evt:${consumerKey}:${eventId}`;
}

/**
 * The named queue of a delivery: `ord:<consumerKey>:<crc32(partitionKey) mod 32>` for
 * `REVISION_MONOTONIC` consumers, so one partition's deliveries run in order; none otherwise.
 */
export function deliveryQueue(
  subscription: Pick<Subscription, 'consumerKey' | 'ordering'>,
  partitionKey: string,
): string | undefined {
  switch (subscription.ordering) {
    case 'NONE':
      return undefined;
    case 'REVISION_MONOTONIC':
      return `ord:${subscription.consumerKey}:${String(crc32(partitionKey) % ORDERED_QUEUE_SHARDS)}`;
  }
}

/** The outbox row a delivery job is built from. */
export type DeliveredEvent = {
  readonly eventId: PrefixedId<'obx'>;
  readonly tenantId: TenantId;
  readonly partitionKey: string;
};

/**
 * The job that delivers `event` to `subscription` (S02 design §5.7): keyed per consumer and event
 * in `preserve_run_at` mode, so publishing the same row twice adds no second job.
 */
export function deliveryJob(
  subscription: Subscription,
  event: DeliveredEvent,
): JobSpec<DeliveryJobPayload> {
  const queue = deliveryQueue(subscription, event.partitionKey);
  return {
    task: subscription.task,
    payload: { eventId: event.eventId, consumerKey: subscription.consumerKey },
    tenantId: event.tenantId,
    jobKey: deliveryJobKey(subscription.consumerKey, event.eventId),
    jobKeyMode: 'preserve_run_at',
    ...(queue === undefined ? {} : { queue }),
    ...(subscription.maxAttempts === undefined ? {} : { maxAttempts: subscription.maxAttempts }),
    ...(subscription.backoff === undefined ? {} : { backoff: subscription.backoff }),
    ...(subscription.timeoutMs === undefined ? {} : { timeoutMs: subscription.timeoutMs }),
  };
}
