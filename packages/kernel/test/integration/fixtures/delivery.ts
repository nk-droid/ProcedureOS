import { CommandRejected, buildEventRegistry, defineEvent } from '@procedureos/contracts';
import type {
  CorrelationId,
  Instant,
  OutboxEventInput,
  PrefixedId,
  TenantId,
  TrustedContext,
  Tx,
} from '@procedureos/contracts';
import { z } from 'zod';
import { AuditPayloadRegistry } from '../../../src/audit/payload-registry.js';
import { KernelAuditWriter } from '../../../src/audit/writer.js';
import { txClient } from '../../../src/db/tx.js';
import type { Database } from '../../../src/db/tx.js';
import { TaskRegistry } from '../../../src/jobs/define-task.js';
import type {
  AnyTaskDefinition,
  TaskDefinition,
  TenantJobContext,
} from '../../../src/jobs/define-task.js';
import { KernelJobScheduler } from '../../../src/jobs/scheduler.js';
import { DELIVERY_TASK, deliveryTask } from '../../../src/outbox/delivery.js';
import type {
  ConsumerRegistry,
  DeliveryOutcome,
  DeliveryTaskOptions,
  DeliveryTaskPayload,
} from '../../../src/outbox/delivery.js';
import { KernelOutboxWriter } from '../../../src/outbox/writer.js';
import { trustedContext } from '../../../src/testing/context.js';
import type { TestDatabase } from '../../../src/testing/db.js';
import { ids } from './jobs.js';

/** Shared set-up for the delivery suites (T02-032). */
export const NOW = '2026-12-11T10:00:00.000Z' as Instant;

/**
 * Consumer state for the suites: `effects` counts how often a handler ran per event (an effect
 * that is not idempotent on its own), `projection` keeps the latest state per aggregate.
 */
export const DELIVERY_SQL = `
  CREATE TABLE public.it_delivery_effects (
    tenant_id text NOT NULL, consumer_key text NOT NULL, event_id text NOT NULL,
    applied integer NOT NULL DEFAULT 1, PRIMARY KEY (tenant_id, consumer_key, event_id));
  SELECT kernel.apply_tenant_rls('public.it_delivery_effects');
  SELECT kernel.apply_mutable('public.it_delivery_effects');
  CREATE TABLE public.it_delivery_projection (
    tenant_id text NOT NULL, aggregate_id text NOT NULL, revision bigint NOT NULL,
    state text NOT NULL, applied integer NOT NULL DEFAULT 1,
    PRIMARY KEY (tenant_id, aggregate_id));
  SELECT kernel.apply_tenant_rls('public.it_delivery_projection');
  SELECT kernel.apply_mutable('public.it_delivery_projection');`;

export const ExecutionStarted = defineEvent({
  type: 'ExecutionStarted',
  schemaVersion: 1,
  producer: 'S10',
  data: z.strictObject({ runId: z.string().max(64) }),
});
export const ExecutionStateChanged = defineEvent({
  type: 'ExecutionStateChanged',
  schemaVersion: 1,
  producer: 'S10',
  data: z.strictObject({ runId: z.string().max(64), state: z.string().max(32) }),
});
export const TaskAssigned = defineEvent({
  type: 'TaskAssigned',
  schemaVersion: 1,
  producer: 'S11',
  data: z.strictObject({ assignmentId: z.string().max(64) }),
});
export const ProcedureCreated = defineEvent({
  type: 'ProcedureCreated',
  schemaVersion: 1,
  producer: 'S09',
  data: z.strictObject({ procedureId: z.string().max(64) }),
});

export const EVENTS = buildEventRegistry([
  ExecutionStarted,
  ExecutionStateChanged,
  TaskAssigned,
  ProcedureCreated,
  CommandRejected,
]);

export const writer = new KernelOutboxWriter({ ids, events: EVENTS });

export const auditWriter = () =>
  new KernelAuditWriter({
    clock: { now: () => NOW },
    ids,
    payloads: new AuditPayloadRegistry(),
    strictPayloads: true,
  });

/** The request that produced the events, as a user on the global page. */
export const producer = (tenantId: TenantId): TrustedContext =>
  trustedContext({ tenantId, correlationId: ids.next('cor'), causationId: 'cmd_producer' });

/** Commits `events` for `tenantId` in one transaction; resolves with their IDs. */
export const writeEvents = (
  tdb: TestDatabase,
  tenantId: TenantId,
  events: readonly OutboxEventInput[],
  ctx: TrustedContext = producer(tenantId),
): Promise<PrefixedId<'obx'>[]> =>
  tdb.db.withTenantTx(ctx, {}, (tx) => writer.enqueueMany(tx, events));

export const started = (runId: string = ids.next('run')): OutboxEventInput => ({
  eventType: 'ExecutionStarted',
  schemaVersion: 1,
  aggregate: { type: 'execution', id: runId, revision: 1 },
  data: { runId },
  occurredAt: NOW,
});

export const stateChanged = (runId: string, revision: number): OutboxEventInput => ({
  eventType: 'ExecutionStateChanged',
  schemaVersion: 1,
  aggregate: { type: 'execution', id: runId, revision },
  data: { runId, state: `S${String(revision)}` },
  occurredAt: NOW,
});

/** Counts one application of `eventId` by `consumerKey`; a second run would count two. */
export async function applyEffect(
  tx: Tx,
  tenantId: TenantId,
  consumerKey: string,
  eventId: string,
) {
  await txClient(tx).query(
    `INSERT INTO public.it_delivery_effects (tenant_id, consumer_key, event_id) VALUES ($1, $2, $3)
     ON CONFLICT (tenant_id, consumer_key, event_id)
     DO UPDATE SET applied = it_delivery_effects.applied + 1`,
    [tenantId, consumerKey, eventId],
  );
}

/** Sets the projection of `runId` to the event's state, whatever it held. */
export async function project(
  tx: Tx,
  tenantId: TenantId,
  runId: string,
  revision: number,
  state: string,
) {
  await txClient(tx).query(
    `INSERT INTO public.it_delivery_projection (tenant_id, aggregate_id, revision, state)
     VALUES ($1, $2, $3, $4)
     ON CONFLICT (tenant_id, aggregate_id)
     DO UPDATE SET revision = EXCLUDED.revision, state = EXCLUDED.state,
                   applied = it_delivery_projection.applied + 1`,
    [tenantId, runId, revision, state],
  );
}

export const effectsOf = (tdb: TestDatabase, tenantId: TenantId) =>
  tdb.postgres.sql<{ consumer_key: string; event_id: string; applied: number }>(
    `SELECT consumer_key, event_id, applied FROM public.it_delivery_effects
      WHERE tenant_id = $1 ORDER BY consumer_key, event_id`,
    [tenantId],
  );

export const projectionOf = (tdb: TestDatabase, tenantId: TenantId) =>
  tdb.postgres.sql<{ aggregate_id: string; revision: string; state: string }>(
    `SELECT aggregate_id, revision::text, state FROM public.it_delivery_projection
      WHERE tenant_id = $1 ORDER BY aggregate_id`,
    [tenantId],
  );

export type LedgerRow = {
  consumer_key: string;
  dedupe_key: string;
  event_kind: string;
  status: string;
  delivery_count: number;
  ordering_key: string | null;
  ordering_revision: string | null;
  processed_at: Date | null;
  correlation_id: string;
};

export const ledgerOf = (tdb: TestDatabase, tenantId: TenantId) =>
  tdb.postgres.sql<LedgerRow>(
    `SELECT consumer_key, dedupe_key, event_kind, status, delivery_count, ordering_key,
            ordering_revision::text, processed_at, correlation_id
       FROM kernel.inbound_events WHERE tenant_id = $1 ORDER BY consumer_key, dedupe_key`,
    [tenantId],
  );

/** What the runner would set on a delivery job; the publisher passes the event's correlation. */
export type JobOverrides = { readonly attempt?: number; readonly correlationId?: CorrelationId };

export type DeliveryHarness = {
  readonly task: TaskDefinition<typeof DeliveryTaskPayload, 'TENANT'>;
  readonly tasks: TaskRegistry;
  readonly scheduler: KernelJobScheduler;
  readonly outcomes: DeliveryOutcome[];
  readonly invariants: { invariant: string; security: boolean }[];
  /**
   * Runs one delivery attempt in-process, as the runner would for the job
   * `evt:<consumerKey>:<eventId>` of `tenantId`.
   */
  deliver(tenantId: TenantId, payload: DeliveryTaskPayload, job?: JobOverrides): Promise<void>;
};

/**
 * The delivery task over `consumers`; `options` replace any collaborator, `extraTasks` are the
 * tasks consumers schedule.
 */
export function deliveryHarness(
  db: Database,
  consumers: ConsumerRegistry,
  options: Partial<DeliveryTaskOptions> = {},
  extraTasks: readonly AnyTaskDefinition[] = [],
): DeliveryHarness {
  const tasks = new TaskRegistry();
  for (const extra of extraTasks) tasks.register(extra);
  const scheduler = new KernelJobScheduler({ tasks, ids });
  const outcomes: DeliveryOutcome[] = [];
  const invariants: { invariant: string; security: boolean }[] = [];
  const task = deliveryTask({
    db,
    consumers,
    events: EVENTS,
    audit: auditWriter(),
    scheduler,
    ids,
    hooks: {
      onDelivered: (outcome) => outcomes.push(outcome),
      onInvariant: (invariant, security) => invariants.push({ invariant, security }),
    },
    ...options,
  });
  tasks.register(task).seal();
  return {
    task,
    tasks,
    scheduler,
    outcomes,
    invariants,
    deliver: (tenantId, payload, job = {}) =>
      task.handler(jobContext(db, tenantId, payload, job), payload),
  };
}

/** The context the task wrapper builds for a delivery job scheduled by the publisher. */
export function jobContext(
  db: Database,
  tenantId: TenantId,
  payload: DeliveryTaskPayload,
  { attempt = 1, correlationId = ids.next('cor') }: JobOverrides = {},
): TenantJobContext {
  const jobKey = `evt:${payload.consumerKey}:${payload.eventId}`;
  const trusted: TrustedContext = trustedContext({
    tenantId,
    installationId: '',
    cloudId: '',
    principal: { type: 'SYSTEM_JOB', jobKey },
    surface: 'WORKER',
    tokens: { user: false, app: false },
    correlationId,
    causationId: payload.eventId,
    locale: 'en',
    receivedAt: NOW,
  });
  const signal = new AbortController().signal;
  return {
    task: DELIVERY_TASK,
    jobKey,
    attempt,
    maxAttempts: 12,
    correlationId,
    causationId: payload.eventId,
    now: NOW,
    signal,
    tenantId,
    trusted,
    withTenantTx: (fn, opts = {}) => db.withTenantTx(trusted, { ...opts, signal }, fn),
  };
}
