import { crc32 } from 'node:zlib';
import { buildEventRegistry, defineEvent } from '@procedureos/contracts';
import type {
  CorrelationId,
  Instant,
  JobSpec,
  OutboxEventInput,
  PrefixedId,
  TenantId,
  Tx,
} from '@procedureos/contracts';
import pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { z } from 'zod';
import { AuditPayloadRegistry } from '../../src/audit/payload-registry.js';
import { KernelAuditWriter } from '../../src/audit/writer.js';
import { Database, txClient } from '../../src/db/tx.js';
import { KernelError } from '../../src/errors/kernel-error.js';
import { MIN_RETRY_DELAY_MS, backoffCeilingMs } from '../../src/jobs/backoff.js';
import { TaskRegistry, defineTask } from '../../src/jobs/define-task.js';
import { KernelJobScheduler } from '../../src/jobs/scheduler.js';
import type { JobOrigin, PreparedJob } from '../../src/jobs/scheduler.js';
import type { DeadLetterRecord, ResolvedDeadLetter } from '../../src/jobs/task-wrapper.js';
import {
  FANOUT_BACKOFF,
  MAX_FANOUT_ATTEMPTS,
  OutboxPublisher,
} from '../../src/outbox/publisher.js';
import type {
  FanoutFailure,
  OutboxDeadLetterItem,
  OutboxDeadLetterSink,
  OutboxPublisherOptions,
  PublishedBatch,
  PublisherBatchFailure,
  PublisherListenerEvent,
} from '../../src/outbox/publisher.js';
import {
  DeliveryJobPayload,
  SubscriptionRegistry,
  defineSubscription,
} from '../../src/outbox/subscriptions.js';
import type { Subscription } from '../../src/outbox/subscriptions.js';
import { KernelOutboxWriter } from '../../src/outbox/writer.js';
import { trustedContext } from '../../src/testing/context.js';
import { createTestDatabase } from '../../src/testing/db.js';
import type { TestDatabase } from '../../src/testing/db.js';
import { clock, ids, poolsConfig, sleep, startRunner, waitFor } from './fixtures/jobs.js';

/**
 * T02-031: the outbox publisher (S02-DR-081, S02-AC-025, E-09, E-10). Every test writes events for
 * its own tenant and asserts on those only; publishers in other tests may publish them too.
 */
let tdb: TestDatabase;
const databases: Database[] = [];
const NOW = '2026-12-11T10:00:00.000Z' as Instant;

type EventId = PrefixedId<'obx'>;

const ExecutionStarted = defineEvent({
  type: 'ExecutionStarted',
  schemaVersion: 1,
  producer: 'S10',
  data: z.strictObject({ runId: z.string().max(64) }),
});
const TaskAssigned = defineEvent({
  type: 'TaskAssigned',
  schemaVersion: 1,
  producer: 'S11',
  data: z.strictObject({ assignmentId: z.string().max(64) }),
});
const ProcedureCreated = defineEvent({
  type: 'ProcedureCreated',
  schemaVersion: 1,
  producer: 'S09',
  data: z.strictObject({ procedureId: z.string().max(64) }),
});
const writer = new KernelOutboxWriter({
  ids,
  events: buildEventRegistry([ExecutionStarted, TaskAssigned, ProcedureCreated]),
});

const started = (revision = 1): OutboxEventInput => {
  const runId = ids.next('run');
  return {
    eventType: 'ExecutionStarted',
    schemaVersion: 1,
    aggregate: { type: 'execution', id: runId, revision },
    data: { runId },
    occurredAt: NOW,
  };
};
const assigned = (): OutboxEventInput => {
  const assignmentId = ids.next('asg');
  return {
    eventType: 'TaskAssigned',
    schemaVersion: 1,
    aggregate: { type: 'assignment', id: assignmentId, revision: 1 },
    data: { assignmentId },
    occurredAt: NOW,
  };
};
const created = (): OutboxEventInput => {
  const procedureId = ids.next('prc');
  return {
    eventType: 'ProcedureCreated',
    schemaVersion: 1,
    aggregate: { type: 'procedure', id: procedureId, revision: 1 },
    data: { procedureId },
    occurredAt: NOW,
  };
};

const context = (tenantId: TenantId) =>
  trustedContext({ tenantId, correlationId: ids.next('cor'), causationId: 'cmd_publish_test' });

/** Commits `events` for `tenantId` in one transaction. */
const write = (
  tenantId: TenantId,
  events: readonly OutboxEventInput[],
  ctx = context(tenantId),
): Promise<EventId[]> => tdb.db.withTenantTx(ctx, {}, (tx) => writer.enqueueMany(tx, events));

type Delivery = {
  readonly consumerKey: string;
  readonly eventId: string;
  readonly tenantId: TenantId;
  readonly jobKey: string;
  readonly correlationId: CorrelationId;
  readonly causationId: string | null;
};
const deliveries: Delivery[] = [];

const tasks = new TaskRegistry()
  .register(
    defineTask({
      key: 'test.deliver',
      payload: DeliveryJobPayload,
      scope: 'TENANT',
      handler: (ctx, payload) => {
        deliveries.push({
          consumerKey: payload.consumerKey,
          eventId: payload.eventId,
          tenantId: ctx.tenantId,
          jobKey: ctx.jobKey,
          correlationId: ctx.correlationId,
          causationId: ctx.causationId,
        });
        return Promise.resolve();
      },
    }),
  )
  .seal();

const board = defineSubscription({
  consumerKey: 'run-board',
  eventTypes: ['ExecutionStarted', 'TaskAssigned'],
  ordering: 'NONE',
  task: 'test.deliver',
  maxAttempts: 12,
});
const timeline = defineSubscription({
  consumerKey: 'run-timeline',
  eventTypes: ['ExecutionStarted'],
  ordering: 'REVISION_MONOTONIC',
  task: 'test.deliver',
});
const registry = (...subscriptions: Subscription[]) => {
  const result = new SubscriptionRegistry();
  for (const subscription of subscriptions) result.register(subscription);
  return result.seal();
};

const eventIdOf = (spec: JobSpec | PreparedJob): string =>
  ('definition' in spec ? (spec.data as DeliveryJobPayload) : (spec.payload as DeliveryJobPayload))
    .eventId;

/** Fails the fan-out of chosen events: before the database, inside it, or by dropping the connection. */
class FaultyScheduler extends KernelJobScheduler {
  readonly refuse = new Set<string>();
  readonly abort = new Set<string>();
  readonly crash = new Set<string>();

  override prepare(spec: JobSpec): PreparedJob {
    if (this.refuse.has(eventIdOf(spec))) {
      throw new KernelError('DEPENDENCY_UNAVAILABLE', 'delivery store refused the job');
    }
    return super.prepare(spec);
  }

  override async schedule(tx: Tx, spec: JobSpec | PreparedJob, origin?: JobOrigin): Promise<void> {
    await super.schedule(tx, spec, origin);
    const eventId = eventIdOf(spec);
    // After the event's first job is added: its savepoint must undo that job too.
    if (this.abort.has(eventId)) await txClient(tx).query('SELECT 1 / 0');
    if (this.crash.has(eventId)) {
      await txClient(tx).query('SELECT pg_terminate_backend(pg_backend_pid())');
    }
  }
}

class RecordingDeadLetters implements OutboxDeadLetterSink {
  readonly items: OutboxDeadLetterItem[] = [];
  readonly resolved: string[][] = [];
  failing = false;

  deadLetterEvent(_tx: Tx, item: OutboxDeadLetterItem): Promise<DeadLetterRecord> {
    if (this.failing) return Promise.reject(new Error('dead-letter store unavailable'));
    this.items.push(item);
    return Promise.resolve({ dlqId: ids.next('dlq'), revision: 1, reopened: false });
  }

  resolvePublished(_tx: Tx, eventIds: readonly string[]): Promise<readonly ResolvedDeadLetter[]> {
    this.resolved.push([...eventIds]);
    return Promise.resolve([]);
  }
}

type Harness = {
  readonly publisher: OutboxPublisher;
  readonly scheduler: FaultyScheduler;
  readonly deadLetters: RecordingDeadLetters;
  readonly batches: PublishedBatch[];
  readonly batchFailures: PublisherBatchFailure[];
  readonly listener: PublisherListenerEvent[];
  readonly db: Database;
};

/** A publisher on its own `Database` (instance `name`, so its LISTEN session can be found). */
function publisherFor(
  name: string,
  options: Partial<OutboxPublisherOptions> = {},
  subscriptions = registry(board, timeline),
): Harness {
  const db = new Database(poolsConfig(tdb.postgres, { POS_INSTANCE_ID: name }));
  databases.push(db);
  const scheduler = new FaultyScheduler({ tasks, ids });
  const deadLetters = new RecordingDeadLetters();
  const batches: PublishedBatch[] = [];
  const batchFailures: PublisherBatchFailure[] = [];
  const listener: PublisherListenerEvent[] = [];
  const publisher = new OutboxPublisher({
    db,
    scheduler,
    subscriptions,
    audit: new KernelAuditWriter({
      clock,
      ids,
      payloads: new AuditPayloadRegistry(),
      strictPayloads: true,
    }),
    deadLetters,
    clock,
    random: () => 0,
    hooks: {
      onBatch: (batch) => batches.push(batch),
      onBatchFailed: (failure) => batchFailures.push(failure),
      onListener: (event) => listener.push(event),
    },
    ...options,
  });
  return { publisher, scheduler, deadLetters, batches, batchFailures, listener, db };
}

type OutboxRow = {
  id: string;
  status: string;
  attempts: number;
  published_at: Date | null;
  last_error_code: string | null;
  due_in_ms: number;
};

const rows = (eventIds: readonly string[]) =>
  tdb.postgres.sql<OutboxRow>(
    `SELECT id, status, attempts, published_at, last_error_code,
            (extract(epoch FROM available_at - now()) * 1000)::float8 AS due_in_ms
       FROM kernel.outbox_events WHERE id = ANY ($1::text[]) ORDER BY seq`,
    [eventIds],
  );
const row = async (eventId: string) => {
  const [found] = await rows([eventId]);
  if (found === undefined) throw new Error(`no outbox row ${eventId}`);
  return found;
};
const statuses = async (eventIds: readonly string[]) =>
  Object.fromEntries((await rows(eventIds)).map((r) => [r.id, r.status]));

type StoredJob = {
  key: string;
  task: string;
  queue: string | null;
  revision: number;
  payload: { data: DeliveryJobPayload; __pos: Record<string, unknown> };
};

/** The tenant's delivery jobs still in Graphile (no runner executes them in these tests). */
const jobsOf = (tenantId: TenantId) =>
  tdb.postgres.sql<StoredJob>(
    `SELECT j.key, t.identifier AS task, q.queue_name AS queue, j.revision, j.payload
       FROM graphile_worker._private_jobs j
       JOIN graphile_worker._private_tasks t ON t.id = j.task_id
       LEFT JOIN graphile_worker._private_job_queues q ON q.id = j.job_queue_id
      WHERE j.key LIKE $1 ORDER BY j.key`,
    [`${tenantId}:evt:%`],
    'pos_kernel',
  );

/** Makes a backed-off row due now, as the clock would after its delay. */
const makeDue = (eventId: string) =>
  tdb.postgres.sql(
    'UPDATE kernel.outbox_events SET available_at = now() WHERE id = $1',
    [eventId],
    'pos_kernel',
  );

const failureOf = (batch: PublishedBatch | undefined, eventId: string) =>
  batch?.failures.find((failure) => failure.eventId === eventId);

beforeAll(async () => {
  tdb = await createTestDatabase();
});

afterAll(async () => {
  await Promise.all(databases.map((db) => db.end()));
  await tdb.stop();
});

describe('fan-out (S02-AC-025)', () => {
  it('delivers each committed event to every subscriber and nothing of a rolled-back one', async () => {
    const tenant = ids.next('tnt');
    const ctx = context(tenant);
    const [runStarted, taskAssigned] = await write(tenant, [started(), assigned()], ctx);
    const [procedureCreated] = await write(tenant, [created()]);
    let rolledBack: EventId[] = [];
    await expect(
      tdb.db.withTenantTx(context(tenant), {}, async (tx) => {
        rolledBack = await writer.enqueueMany(tx, [started()]);
        throw new Error('command failed');
      }),
    ).rejects.toThrow('command failed');

    const runnerDb = new Database(poolsConfig(tdb.postgres, { POS_INSTANCE_ID: 'ac025-runner' }));
    databases.push(runnerDb);
    const jobs = await startRunner(tdb.postgres, runnerDb, tasks);
    const { publisher } = publisherFor('ac025');
    try {
      await publisher.start();
      const mine = () => deliveries.filter((d) => d.tenantId === tenant);
      await waitFor(() => (mine().length >= 3 ? true : undefined), 15_000, 'three deliveries');
      // Late duplicates would show up here.
      await sleep(300);
      expect(
        mine()
          .map((d) => `${d.consumerKey}:${d.eventId}`)
          .sort(),
      ).toEqual(
        [
          `run-board:${String(runStarted)}`,
          `run-board:${String(taskAssigned)}`,
          `run-timeline:${String(runStarted)}`,
        ].sort(),
      );
      for (const delivery of mine()) {
        expect(delivery).toMatchObject({
          jobKey: `evt:${delivery.consumerKey}:${delivery.eventId}`,
          correlationId: ctx.correlationId,
          causationId: delivery.eventId,
        });
      }
      expect(deliveries.some((d) => rolledBack.includes(d.eventId as EventId))).toBe(false);
      expect(rolledBack).toHaveLength(1);
      expect(await rows(rolledBack)).toEqual([]);

      const published = await rows([runStarted, taskAssigned, procedureCreated] as EventId[]);
      expect(published.map((r) => r.status)).toEqual(['PUBLISHED', 'PUBLISHED', 'PUBLISHED']);
      expect(published.every((r) => r.published_at instanceof Date && r.attempts === 0)).toBe(true);
    } finally {
      await publisher.stop();
      await jobs.runner.stop();
    }
  });

  it('adds keyed jobs, queued per partition for REVISION_MONOTONIC, with the row marked PUBLISHED', async () => {
    const tenant = ids.next('tnt');
    const ctx = context(tenant);
    const event = started(3);
    const [runStarted, procedureCreated] = await write(tenant, [event, created()], ctx);
    const { publisher } = publisherFor('shape');

    const batch = await publisher.publishOnce();
    expect(batch.isolated).toBe(false);
    expect(batch.failures).toEqual([]);
    expect(batch.published.filter((p) => p.tenantId === tenant)).toEqual([
      expect.objectContaining({ eventId: runStarted, eventType: 'ExecutionStarted', jobs: 2 }),
      // E-09: nobody subscribes to ProcedureCreated; it is published without jobs.
      expect.objectContaining({
        eventId: procedureCreated,
        eventType: 'ProcedureCreated',
        jobs: 0,
      }),
    ]);
    expect(await statuses([runStarted, procedureCreated] as EventId[])).toEqual({
      [String(runStarted)]: 'PUBLISHED',
      [String(procedureCreated)]: 'PUBLISHED',
    });

    const partition = `execution:${event.aggregate.id}`;
    const meta = {
      tenantId: tenant,
      correlationId: ctx.correlationId,
      causationId: runStarted,
      attempt: 1,
    };
    expect(await jobsOf(tenant)).toEqual([
      {
        key: `${tenant}:evt:run-board:${String(runStarted)}`,
        task: 'test.deliver',
        queue: null,
        revision: 0,
        payload: {
          data: { eventId: runStarted, consumerKey: 'run-board' },
          __pos: expect.objectContaining({ ...meta, maxAttempts: 12 }) as unknown,
        },
      },
      {
        key: `${tenant}:evt:run-timeline:${String(runStarted)}`,
        task: 'test.deliver',
        queue: `ord:run-timeline:${String(crc32(partition) % 32)}`,
        revision: 0,
        payload: {
          data: { eventId: runStarted, consumerKey: 'run-timeline' },
          __pos: expect.objectContaining({ ...meta, maxAttempts: 10 }) as unknown,
        },
      },
    ]);
    // A second pass finds nothing of the tenant's left to publish.
    const again = await publisher.publishOnce();
    expect(again.published.some((p) => p.tenantId === tenant)).toBe(false);
  });

  it('gives a subscriber added later only the events published after it (E-10)', async () => {
    const tenant = ids.next('tnt');
    const before = publisherFor('e10-before', {}, registry(board));
    const [first] = await write(tenant, [started()]);
    await before.publisher.publishOnce();

    const after = publisherFor('e10-after', {}, registry(board, timeline));
    const [second] = await write(tenant, [started()]);
    await after.publisher.publishOnce();

    expect((await jobsOf(tenant)).map((job) => job.key)).toEqual(
      [
        `${tenant}:evt:run-board:${String(first)}`,
        `${tenant}:evt:run-board:${String(second)}`,
        `${tenant}:evt:run-timeline:${String(second)}`,
      ].sort(),
    );
  });
});

describe('concurrent publishers', () => {
  it('never publish a row twice (SKIP LOCKED and job keys)', async () => {
    const tenants = [ids.next('tnt'), ids.next('tnt'), ids.next('tnt')];
    const written = new Set<string>();
    for (const tenant of tenants) {
      for (const id of await write(
        tenant,
        Array.from({ length: 40 }, () => started()),
      )) {
        written.add(id);
      }
    }
    const publishers = ['race-a', 'race-b', 'race-c'].map((name) =>
      publisherFor(name, { batchSize: 15 }),
    );

    const drain = async (harness: Harness) => {
      const mine: string[] = [];
      for (;;) {
        const batch = await harness.publisher.publishOnce();
        mine.push(...batch.published.map((p) => p.eventId).filter((id) => written.has(id)));
        if (batch.selected === 0) return mine;
      }
    };
    const results = await Promise.all(publishers.map(drain));

    const all = results.flat();
    expect(new Set(all).size).toBe(written.size);
    expect(all).toHaveLength(written.size);
    expect(results.filter((mine) => mine.length > 0).length).toBeGreaterThan(1);
    for (const tenant of tenants) {
      const jobs = await jobsOf(tenant);
      // Two subscribers per ExecutionStarted; no job was ever added a second time.
      expect(jobs).toHaveLength(80);
      expect(jobs.every((job) => job.revision === 0)).toBe(true);
    }
    expect(new Set(Object.values(await statuses([...written])))).toEqual(new Set(['PUBLISHED']));
  });
});

describe('fan-out failures (S02-DR-081)', () => {
  it('holds back only the failing row and retries it after backoff', async () => {
    const tenant = ids.next('tnt');
    const [ok1, failing, ok2] = (await write(tenant, [started(), started(), started()])) as [
      EventId,
      EventId,
      EventId,
    ];
    const { publisher, scheduler } = publisherFor('abort');
    scheduler.abort.add(failing);

    const batch = await publisher.publishOnce();
    expect(batch.isolated).toBe(true);
    expect(batch.published.map((p) => p.eventId)).toEqual(expect.arrayContaining([ok1, ok2]));
    expect(failureOf(batch, failing)).toEqual({
      eventId: failing,
      eventType: 'ExecutionStarted',
      tenantId: tenant,
      correlationId: expect.stringMatching(/^cor_/) as unknown,
      attempts: 1,
      outcome: 'RETRY_SCHEDULED',
      errorCode: 'INTERNAL_ERROR',
      retryDelayMs: MIN_RETRY_DELAY_MS,
    });
    const held = await row(failing);
    expect(held).toMatchObject({
      status: 'PENDING',
      attempts: 1,
      last_error_code: 'INTERNAL_ERROR',
    });
    expect(held.due_in_ms).toBeGreaterThan(MIN_RETRY_DELAY_MS - 500);
    expect(held.due_in_ms).toBeLessThanOrEqual(MIN_RETRY_DELAY_MS);
    // The failing row's first job was added before the failure; its savepoint removed it.
    expect((await jobsOf(tenant)).map((job) => job.payload.data.eventId).sort()).toEqual(
      [ok1, ok1, ok2, ok2].sort(),
    );

    scheduler.abort.delete(failing);
    expect(failureOf(await publisher.publishOnce(), failing)).toBeUndefined();
    expect((await row(failing)).status).toBe('PENDING');
    await waitFor(async () => ((await row(failing)).due_in_ms <= 0 ? true : undefined), 3_000);
    const retried = await publisher.publishOnce();
    expect(retried.published.map((p) => p.eventId)).toContain(failing);
    expect(await row(failing)).toMatchObject({ status: 'PUBLISHED', attempts: 1 });
    expect(await jobsOf(tenant)).toHaveLength(6);
  });

  it('backs off with full jitter, then dead-letters at attempt 10 with a SYSTEM audit row', async () => {
    const tenant = ids.next('tnt');
    const ctx = context(tenant);
    const event = started(7);
    const [poison] = (await write(tenant, [event], ctx)) as [EventId];
    const { publisher, scheduler, deadLetters } = publisherFor('poison', { random: () => 0.999 });
    scheduler.refuse.add(poison);

    const outcomes: FanoutFailure[] = [];
    const whileBackingOff: (FanoutFailure | undefined)[] = [];
    for (let attempt = 1; attempt <= MAX_FANOUT_ATTEMPTS; attempt += 1) {
      const batch = await publisher.publishOnce();
      // No statement failed: refusals are recorded without redoing the batch.
      expect(batch.isolated).toBe(false);
      const failure = failureOf(batch, poison);
      if (failure === undefined) throw new Error(`attempt ${String(attempt)} did not fail`);
      outcomes.push(failure);
      if (attempt < MAX_FANOUT_ATTEMPTS) {
        whileBackingOff.push(failureOf(await publisher.publishOnce(), poison));
        await makeDue(poison);
      }
    }
    // Before its delay ran out, the row was not even selected.
    expect(whileBackingOff).toEqual(Array.from({ length: 9 }, () => undefined));

    expect(outcomes.map((o) => [o.attempts, o.outcome])).toEqual([
      ...Array.from({ length: 9 }, (_, i) => [i + 1, 'RETRY_SCHEDULED']),
      [10, 'DEAD_LETTERED'],
    ]);
    for (const outcome of outcomes.slice(0, 9)) {
      const ceiling = backoffCeilingMs(outcome.attempts, FANOUT_BACKOFF);
      expect(outcome.retryDelayMs).toBeGreaterThanOrEqual(MIN_RETRY_DELAY_MS);
      expect(outcome.retryDelayMs).toBeLessThanOrEqual(Math.max(MIN_RETRY_DELAY_MS, ceiling));
    }
    // 1 s·2^(n−1): the ninth failure may wait up to 256 s.
    expect(outcomes[8]?.retryDelayMs).toBeGreaterThan(250_000);
    expect(await row(poison)).toMatchObject({
      status: 'DEAD_LETTERED',
      attempts: 10,
      last_error_code: 'DEPENDENCY_UNAVAILABLE',
    });
    expect(await jobsOf(tenant)).toEqual([]);

    expect(deadLetters.items).toEqual([
      {
        sourceKind: 'OUTBOX_FANOUT',
        tenantId: tenant,
        outboxEventId: poison,
        eventType: 'ExecutionStarted',
        schemaVersion: 1,
        consumerKeys: ['run-board', 'run-timeline'],
        attempts: 10,
        lastFailedAt: expect.any(String) as unknown,
        lastErrorCode: 'DEPENDENCY_UNAVAILABLE',
        lastErrorClass: 'TRANSIENT',
        errorFingerprint: expect.stringMatching(/^sha256:[0-9a-f]{64}$/) as unknown,
        correlationId: ctx.correlationId,
        dataOrigin: 'LIVE',
      },
    ]);
    expect(
      await tdb.postgres.sql(
        `SELECT kind, action, result, error_code, principal_type, principal_ref, surface,
                correlation_id, causation_id, aggregate_type, aggregate_id, aggregate_revision
           FROM kernel.audit_events WHERE tenant_id = $1`,
        [tenant],
      ),
    ).toEqual([
      {
        kind: 'SYSTEM',
        action: 'kernel.outbox.deadLettered',
        result: 'ERROR',
        error_code: 'DEPENDENCY_UNAVAILABLE',
        principal_type: 'SYSTEM_JOB',
        principal_ref: 'SYSTEM_JOB:outbox.publish',
        surface: 'WORKER',
        correlation_id: ctx.correlationId,
        causation_id: poison,
        aggregate_type: 'execution',
        aggregate_id: event.aggregate.id,
        aggregate_revision: '7',
      },
    ]);

    // Dead-lettered rows are no longer due.
    await makeDue(poison);
    expect(failureOf(await publisher.publishOnce(), poison)).toBeUndefined();
  });

  it('keeps the row pending at its last attempt when the dead-letter hand-off fails', async () => {
    const tenant = ids.next('tnt');
    const [poison] = (await write(tenant, [started()])) as [EventId];
    await tdb.postgres.sql(
      'UPDATE kernel.outbox_events SET attempts = 9 WHERE id = $1',
      [poison],
      'pos_kernel',
    );
    const { publisher, scheduler, deadLetters } = publisherFor('handoff');
    scheduler.refuse.add(poison);
    deadLetters.failing = true;

    const failure = failureOf(await publisher.publishOnce(), poison);
    expect(failure).toMatchObject({
      attempts: 10,
      outcome: 'DEAD_LETTER_FAILED',
      errorCode: 'DEPENDENCY_UNAVAILABLE',
      handoffErrorCode: 'INTERNAL_ERROR',
      retryDelayMs: MIN_RETRY_DELAY_MS,
    });
    expect(await row(poison)).toMatchObject({
      status: 'PENDING',
      attempts: 10,
      last_error_code: 'DEPENDENCY_UNAVAILABLE',
    });
    expect(
      await tdb.postgres.sql('SELECT id FROM kernel.audit_events WHERE tenant_id = $1', [tenant]),
    ).toEqual([]);

    deadLetters.failing = false;
    await makeDue(poison);
    expect(failureOf(await publisher.publishOnce(), poison)).toMatchObject({
      attempts: 10,
      outcome: 'DEAD_LETTERED',
    });
    expect((await row(poison)).status).toBe('DEAD_LETTERED');
    expect(deadLetters.items.map((item) => item.outboxEventId)).toEqual([poison]);
  });

  it('leaves the whole batch pending, without jobs, when its connection dies before commit', async () => {
    const tenant = ids.next('tnt');
    const written = await write(tenant, [started(), started(), started()]);
    const { publisher, scheduler } = publisherFor('crash');
    scheduler.crash.add(written[1] ?? '');

    await expect(publisher.publishOnce()).rejects.toThrow();
    expect(new Set(Object.values(await statuses(written)))).toEqual(new Set(['PENDING']));
    expect((await rows(written)).every((r) => r.attempts === 0)).toBe(true);
    expect(await jobsOf(tenant)).toEqual([]);

    scheduler.crash.clear();
    const batch = await publisher.publishOnce();
    expect(batch.published.map((p) => p.eventId)).toEqual(expect.arrayContaining(written));
    const jobs = await jobsOf(tenant);
    expect(jobs).toHaveLength(6);
    expect(jobs.every((job) => job.revision === 0)).toBe(true);
  });
});

describe('the publishing loop', () => {
  const listenPid = async (name: string) => {
    const [found] = await tdb.postgres.sql<{ pid: number }>(
      `SELECT pid FROM pg_stat_activity WHERE application_name = $1`,
      [`pos-worker-${name}-listen`],
      'admin',
    );
    return found?.pid;
  };

  it('publishes on NOTIFY without waiting for the poll', async () => {
    const tenant = ids.next('tnt');
    const { publisher, listener } = publisherFor('notify', { pollIntervalMs: 60_000 });
    try {
      await publisher.start();
      expect(listener).toEqual([{ type: 'listening', reconnected: false }]);
      expect(publisher.listening).toBe(true);
      const [event] = await write(tenant, [started()]);
      const begin = Date.now();
      await waitFor(
        async () => ((await row(event ?? '')).status === 'PUBLISHED' ? true : undefined),
        3_000,
        'publication on NOTIFY',
      );
      expect(Date.now() - begin).toBeLessThan(2_000);
      expect(publisher.heartbeatAgeMs()).toBeLessThan(2_000);
    } finally {
      await publisher.stop();
    }
    expect(publisher.state).toBe('stopped');
    expect(publisher.listening).toBe(false);
    await waitFor(
      async () => ((await listenPid('notify')) === undefined ? true : undefined),
      3_000,
      'closed session',
    );
  });

  it('keeps polling while its LISTEN session is down', async () => {
    const tenant = ids.next('tnt');
    const { publisher, listener } = publisherFor('poll', {
      pollIntervalMs: 200,
      listenRetryDelayMs: () => 60_000,
    });
    try {
      await publisher.start();
      await tdb.postgres.sql('SELECT pg_terminate_backend($1)', [await listenPid('poll')], 'admin');
      await waitFor(() => (publisher.listening ? undefined : true), 5_000, 'lost session');
      expect(listener.at(-1)).toMatchObject({ type: 'lost' });

      const [event] = await write(tenant, [started()]);
      await waitFor(
        async () => ((await row(event ?? '')).status === 'PUBLISHED' ? true : undefined),
        3_000,
        'publication by poll',
      );
      expect(publisher.listening).toBe(false);
    } finally {
      await publisher.stop();
    }
  });

  it('listens again after the session drops', async () => {
    const tenant = ids.next('tnt');
    const { publisher, listener } = publisherFor('relisten', {
      pollIntervalMs: 60_000,
      listenRetryDelayMs: () => 50,
    });
    try {
      await publisher.start();
      await tdb.postgres.sql(
        'SELECT pg_terminate_backend($1)',
        [await listenPid('relisten')],
        'admin',
      );
      await waitFor(
        () => (listener.some((e) => e.type === 'listening' && e.reconnected) ? true : undefined),
        5_000,
        'second session',
      );
      expect(listener.map((e) => e.type)).toEqual(['listening', 'lost', 'listening']);

      // With a one-minute poll, only the new session's NOTIFY can publish this promptly.
      const [event] = await write(tenant, [started()]);
      await waitFor(
        async () => ((await row(event ?? '')).status === 'PUBLISHED' ? true : undefined),
        3_000,
        'publication on the new session',
      );
    } finally {
      await publisher.stop();
    }
  });

  it('pauses after a failed batch, lets its heartbeat age, and resumes', async () => {
    const tenant = ids.next('tnt');
    const { publisher, batchFailures } = publisherFor('outage', {
      pollIntervalMs: 100,
      errorRetryMs: 300,
    });
    const locker = new pg.Client({ connectionString: tdb.postgres.url('pos_migrator') });
    await locker.connect();
    try {
      expect(publisher.heartbeatAgeMs()).toBeNull();
      await publisher.start();
      await waitFor(() => (publisher.heartbeatAgeMs() === null ? undefined : true), 3_000);

      // The publisher's lock_timeout (2 s) turns the held table lock into a failed batch.
      await locker.query('BEGIN');
      await locker.query('LOCK TABLE kernel.outbox_events IN ACCESS EXCLUSIVE MODE');
      await waitFor(() => batchFailures[0], 6_000, 'failed batch');
      expect(batchFailures[0]).toEqual({ errorName: 'error', code: 'DEPENDENCY_UNAVAILABLE' });
      expect(publisher.heartbeatAgeMs()).toBeGreaterThan(1_500);
      await locker.query('COMMIT');

      const [event] = await write(tenant, [started()]);
      await waitFor(
        async () => ((await row(event ?? '')).status === 'PUBLISHED' ? true : undefined),
        5_000,
        'publication after the outage',
      );
      expect(publisher.heartbeatAgeMs()).toBeLessThan(1_000);
    } finally {
      await locker.end();
      await publisher.stop();
    }
  });

  it('reads the pending backlog, retries in backoff included, for the gauges (S02 design §8.2)', async () => {
    const { publisher } = publisherFor('backlog');
    // Other tests leave rows pending (backed off, or held at their last attempt): compare deltas.
    const before = await publisher.backlog();
    const tenantId = ids.next('tnt');
    const eventIds = await write(tenantId, [started(), assigned(), created()]);
    const after = await publisher.backlog();
    expect(after.pending - before.pending).toBe(eventIds.length);
    expect(after.oldestAgeSeconds).toBeGreaterThanOrEqual(0);
    expect(after.oldestAgeSeconds).toBeGreaterThanOrEqual(before.oldestAgeSeconds);

    // A published row leaves the backlog; nothing here runs the loop.
    for (let round = 0; round < 10; round += 1) {
      const statusById = await statuses(eventIds);
      if (eventIds.every((id) => statusById[id] === 'PUBLISHED')) break;
      await publisher.publishOnce();
    }
    expect(Object.values(await statuses(eventIds))).toEqual([
      'PUBLISHED',
      'PUBLISHED',
      'PUBLISHED',
    ]);
    expect((await publisher.backlog()).pending).toBeLessThanOrEqual(before.pending);
  });

  it('refuses an open subscription registry and a delivery task the scheduler lacks', () => {
    const db = new Database(poolsConfig(tdb.postgres, { POS_INSTANCE_ID: 'refuse' }));
    databases.push(db);
    const options = (subscriptions: SubscriptionRegistry): OutboxPublisherOptions => ({
      db,
      scheduler: new KernelJobScheduler({ tasks: new TaskRegistry().seal(), ids }),
      subscriptions,
      audit: new KernelAuditWriter({
        clock,
        ids,
        payloads: new AuditPayloadRegistry(),
        strictPayloads: true,
      }),
      deadLetters: new RecordingDeadLetters(),
      clock,
    });
    expect(() => new OutboxPublisher(options(new SubscriptionRegistry()))).toThrow(
      /seal the subscription registry/,
    );
    expect(() => new OutboxPublisher(options(registry(board)))).toThrow(
      /test.deliver is not a registered task/,
    );
    expect(() => new OutboxPublisher({ ...options(registry()), batchSize: 0 })).toThrow(
      /batchSize/,
    );
  });
});
