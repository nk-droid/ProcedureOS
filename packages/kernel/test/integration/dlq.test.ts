import { sha256Of } from '@procedureos/contracts';
import type { PrefixedId, TenantId, Tx } from '@procedureos/contracts';
import type { JobHelpers } from 'graphile-worker';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { z } from 'zod';
import { AuditPayloadRegistry } from '../../src/audit/payload-registry.js';
import { KernelAuditWriter } from '../../src/audit/writer.js';
import { withKernelTx } from '../../src/db/tx.js';
import type { Database } from '../../src/db/tx.js';
import { PermanentError } from '../../src/errors/permanent-error.js';
import { InboundLedger } from '../../src/inbound/ledger.js';
import {
  DeadLetterStore,
  discardDeadLetterItem,
  lockDeadLetterItem,
  replayDeadLetterItem,
} from '../../src/jobs/dead-letter.js';
import type { DeadLetterChangeResult } from '../../src/jobs/dead-letter.js';
import { PlatformDeadLetters } from '../../src/jobs/platform-dead-letters.js';
import { TaskRegistry, defineTask } from '../../src/jobs/define-task.js';
import type { DeadLetteredItem } from '../../src/jobs/define-task.js';
import { KernelJobScheduler } from '../../src/jobs/scheduler.js';
import { wrapTask } from '../../src/jobs/task-wrapper.js';
import type { JobAttemptResult } from '../../src/jobs/task-wrapper.js';
import { ConsumerRegistry, deliveryTask, subscribe } from '../../src/outbox/delivery.js';
import { OutboxPublisher } from '../../src/outbox/publisher.js';
import type { OutboxDeadLetterItem } from '../../src/outbox/publisher.js';
import { SubscriptionRegistry, deliveryJob } from '../../src/outbox/subscriptions.js';
import { trustedContext } from '../../src/testing/context.js';
import { createTestDatabase } from '../../src/testing/db.js';
import type { TestDatabase } from '../../src/testing/db.js';
import {
  DELIVERY_SQL,
  EVENTS,
  auditWriter,
  ledgerOf,
  project,
  projectionOf,
  stateChanged,
  writeEvents,
} from './fixtures/delivery.js';
import { clock, ids, jobDatabase, startRunner, waitFor } from './fixtures/jobs.js';
import type { JobHarness } from './fixtures/jobs.js';

/**
 * T02-035: dead-letter items end to end (S02-AC-032; S02 design §5.10). The task wrapper and the
 * publisher record them through `DeadLetterStore`; a replay enqueues the work once more with
 * `__pos.dlqId`, and its outcome resolves or reopens the same item.
 */
let tdb: TestDatabase;
let runnerDb: Database;
let jobs: JobHarness;
const store = new DeadLetterStore({ ids, clock });
const tenant = ids.next('tnt');
const Payload = z.strictObject({ label: z.string() });
const InboundPayload = z.strictObject({ label: z.string(), inboundId: z.string() });
const ledger = new InboundLedger({ ids });

/** Runs per label; labels in `failing` fail permanently. */
const runs = new Map<string, number>();
const failing = new Set<string>();
const hooked: DeadLetteredItem[] = [];
const ran = (label: string) => {
  runs.set(label, (runs.get(label) ?? 0) + 1);
  if (failing.has(label)) throw new PermanentError('CONNECTION_REVOKED', 'the target refused');
};
const onDeadLetter = (_tx: Tx, item: DeadLetteredItem) => {
  hooked.push(item);
  return Promise.resolve();
};

/** Revisions of `ExecutionStateChanged` the board consumer fails on. */
const poison = new Set<number>();
const boardRuns: number[] = [];
const consumers = new ConsumerRegistry()
  .register(
    subscribe({
      consumerKey: 'dlq-board',
      eventTypes: ['ExecutionStateChanged'],
      ordering: 'REVISION_MONOTONIC',
      handler: async (ctx, event) => {
        const revision = event.aggregate.revision;
        boardRuns.push(revision);
        if (poison.has(revision)) throw new PermanentError('POISON', 'cannot apply');
        await project(ctx.tx, ctx.trusted.tenantId, event.aggregate.id, revision, 'seen');
      },
    }),
  )
  .seal();

const tasks = new TaskRegistry()
  .register(
    defineTask({
      key: 'dlq.job',
      payload: Payload,
      scope: 'TENANT',
      maxAttempts: 1,
      handler: (_ctx, p) => {
        ran(p.label);
        return Promise.resolve();
      },
      onDeadLetter,
    }),
  )
  .register(
    defineTask({
      key: 'dlq.platform',
      payload: Payload,
      scope: 'PLATFORM',
      maxAttempts: 1,
      handler: (_ctx, p) => {
        ran(p.label);
        return Promise.resolve();
      },
    }),
  )
  .register(
    defineTask({
      key: 'dlq.inbound',
      payload: InboundPayload,
      scope: 'TENANT',
      maxAttempts: 1,
      handler: async (ctx, p) => {
        ran(p.label);
        await ctx.withTenantTx((tx) =>
          ledger.settle(tx, p.inboundId as PrefixedId<'ibe'>, 'PROCESSED'),
        );
      },
      deadLetterItem: (_tx, item) => {
        const { inboundId } = InboundPayload.parse(item.payload);
        return Promise.resolve({
          ...item,
          sourceKind: 'INBOUND_EVENT',
          inboundEventId: inboundId as PrefixedId<'ibe'>,
        });
      },
      onDeadLetter,
    }),
  );
const scheduler = new KernelJobScheduler({ tasks, ids });

type ItemRow = {
  id: PrefixedId<'dlq'>;
  tenant_id: string | null;
  source_kind: string;
  task: string;
  consumer_key: string | null;
  job_key: string | null;
  outbox_event_id: string | null;
  inbound_event_id: string | null;
  original_payload: unknown;
  attempts: number;
  last_error_code: string;
  last_error_class: string;
  status: string;
  replay_count: number;
  resolved_by: string | null;
  resolved_at: Date | null;
  resolution_note: string | null;
  correlation_id: string;
  data_origin: string;
  revision: string;
};

const items = (where: string, params: readonly unknown[]) =>
  tdb.postgres.sql<ItemRow>(
    `SELECT id, tenant_id, source_kind, task, consumer_key, job_key, outbox_event_id,
            inbound_event_id, original_payload, attempts, last_error_code, last_error_class,
            status, replay_count, resolved_by, resolved_at, resolution_note, correlation_id,
            data_origin, revision::text
       FROM kernel.dead_letter_items WHERE ${where} ORDER BY created_at, id`,
    params,
  );

/** The single item of `jobKey` once it has `status`. */
const itemOf = (jobKey: string, status = 'OPEN', revision?: number) =>
  waitFor(
    async () => {
      const [row] = await items('job_key = $1', [jobKey]);
      if (row?.status !== status) return undefined;
      if (revision !== undefined && Number(row.revision) !== revision) return undefined;
      return row;
    },
    15_000,
    `${jobKey} ${status}`,
  );

const audits = (aggregateId: string) =>
  tdb.postgres.sql<{ kind: string; action: string; result: string; principal_ref: string }>(
    `SELECT kind, action, result, principal_ref FROM kernel.audit_events
      WHERE aggregate_type = 'dead_letter_item' AND aggregate_id = $1 ORDER BY seq`,
    [aggregateId],
  );

const admin = (tenantId: TenantId = tenant) =>
  trustedContext({ tenantId, correlationId: ids.next('cor') });

const schedule = (taskKey: string, payload: object, jobKey: string) =>
  tdb.db.withTenantTx(admin(), {}, (tx) =>
    scheduler.schedule(tx, { task: taskKey, payload, tenantId: tenant, jobKey }),
  );

/** Replays `dlqId` as the tenant's admin would, through the tenant transaction. */
const replay = (dlqId: string, tenantId: TenantId = tenant) =>
  tdb.db.withTenantTx(admin(tenantId), {}, async (tx): Promise<DeadLetterChangeResult | null> => {
    const item = await lockDeadLetterItem(tx, dlqId);
    if (item === null) return null;
    return replayDeadLetterItem(tx, item, { scheduler, now: clock.now() });
  });

beforeAll(async () => {
  tdb = await createTestDatabase({ setupSql: [DELIVERY_SQL] });
  tasks
    .register(
      deliveryTask({
        db: tdb.db,
        consumers,
        events: EVENTS,
        audit: auditWriter(),
        scheduler,
        ids,
      }),
    )
    .seal();
  runnerDb = jobDatabase(tdb.postgres);
  jobs = await startRunner(tdb.postgres, runnerDb, tasks, { scheduler, deadLetters: store });
});

afterAll(async () => {
  await jobs.runner.stop();
  await runnerDb.end();
  await tdb.stop();
});

describe('dead-lettered jobs (S02-DR-094)', () => {
  it('become an OPEN item, audited and handed to onDeadLetter', async () => {
    failing.add('a');
    await schedule('dlq.job', { label: 'a' }, 'dlqjob-a');
    const item = await itemOf('dlqjob-a');

    expect(item).toMatchObject({
      tenant_id: tenant,
      source_kind: 'JOB',
      task: 'dlq.job',
      original_payload: { label: 'a' },
      attempts: 1,
      last_error_code: 'PERMANENT:CONNECTION_REVOKED',
      last_error_class: 'PERMANENT',
      replay_count: 0,
      data_origin: 'LIVE',
      revision: '1',
    });
    expect(await audits(item.id)).toEqual([
      {
        kind: 'SYSTEM',
        action: 'kernel.job.deadLettered',
        result: 'ERROR',
        principal_ref: 'SYSTEM_JOB:dlqjob-a',
      },
    ]);
    expect(hooked).toContainEqual(
      expect.objectContaining({ dlqId: item.id, revision: 1, reopened: false, jobKey: 'dlqjob-a' }),
    );
    expect(jobs.log.of('dlqjob-a')).toMatchObject([{ outcome: 'DEAD_LETTERED', dlqId: item.id }]);
  });

  it('are re-processed once by a replay, which resolves the item', async () => {
    const item = await itemOf('dlqjob-a');
    failing.delete('a');
    const before = runs.get('a') ?? 0;

    const replayed = await replay(item.id);
    expect(replayed).toEqual({
      ok: true,
      dlqId: item.id,
      status: 'REPLAYING',
      revision: 2,
      jobKey: `replay:${item.id}:1`,
    });
    const resolved = await itemOf('dlqjob-a', 'RESOLVED');

    expect(runs.get('a')).toBe(before + 1);
    expect(resolved).toMatchObject({
      replay_count: 1,
      resolved_by: `job:replay:${item.id}:1`,
      revision: '3',
    });
    expect(jobs.log.of(`replay:${item.id}:1`)).toMatchObject([
      { outcome: 'SUCCEEDED', dlqId: item.id },
    ]);
    expect((await audits(item.id)).map((row) => row.action)).toEqual([
      'kernel.job.deadLettered',
      'kernel.dlq.resolved',
    ]);
    expect(await items('job_key = $1', ['dlqjob-a'])).toHaveLength(1);
    // A resolved item is not replayed again.
    expect(await replay(item.id)).toEqual({ ok: false, reason: 'DLQ_NOT_OPEN' });
  });

  it('reopen the same item when a replay fails again, until a replay succeeds', async () => {
    failing.add('b');
    await schedule('dlq.job', { label: 'b' }, 'dlqjob-b');
    const item = await itemOf('dlqjob-b');

    expect(await replay(item.id)).toMatchObject({ ok: true, revision: 2 });
    const reopened = await itemOf('dlqjob-b', 'OPEN', 3);
    expect(reopened).toMatchObject({ id: item.id, replay_count: 1, attempts: 1 });
    expect(hooked).toContainEqual(
      expect.objectContaining({ dlqId: item.id, revision: 3, reopened: true }),
    );

    failing.delete('b');
    expect(await replay(item.id)).toMatchObject({ ok: true, jobKey: `replay:${item.id}:2` });
    expect(await itemOf('dlqjob-b', 'RESOLVED')).toMatchObject({ replay_count: 2, revision: '5' });
    expect(await items('job_key = $1', ['dlqjob-b'])).toHaveLength(1);
    expect((await audits(item.id)).map((row) => row.action)).toEqual([
      'kernel.job.deadLettered',
      'kernel.dlq.replayFailed',
      'kernel.dlq.resolved',
    ]);
  });

  it('are discarded with a reason, and then neither replayed nor discarded again', async () => {
    failing.add('c');
    await schedule('dlq.job', { label: 'c' }, 'dlqjob-c');
    const item = await itemOf('dlqjob-c');
    const discard = () =>
      tdb.db.withTenantTx(admin(), {}, async (tx) => {
        const locked = await lockDeadLetterItem(tx, item.id);
        if (locked === null) return null;
        return discardDeadLetterItem(tx, locked, {
          reason: 'The connection was removed for good',
          resolvedBy: 'user:557058:admin',
          now: clock.now(),
        });
      });

    expect(await discard()).toEqual({ ok: true, dlqId: item.id, status: 'DISCARDED', revision: 2 });
    expect(await itemOf('dlqjob-c', 'DISCARDED')).toMatchObject({
      resolution_note: 'The connection was removed for good',
      resolved_by: 'user:557058:admin',
      resolved_at: expect.any(Date) as Date,
    });
    expect(await discard()).toEqual({ ok: false, reason: 'DLQ_NOT_OPEN' });
    expect(await replay(item.id)).toEqual({ ok: false, reason: 'DLQ_NOT_OPEN' });
  });

  it('of platform tasks have no tenant and no tenant can reach them', async () => {
    failing.add('p');
    await withKernelTx(tdb.db, (tx) =>
      scheduler.schedule(
        tx,
        { task: 'dlq.platform', payload: { label: 'p' }, jobKey: 'dlqjob-p' },
        { correlationId: ids.next('cor') },
      ),
    );
    const item = await itemOf('dlqjob-p');

    expect(item).toMatchObject({ tenant_id: null, source_kind: 'JOB', task: 'dlq.platform' });
    expect(jobs.platformEvents).toContain('kernel.job.deadLettered');
    expect(await replay(item.id)).toBeNull();
  });

  it('of platform tasks are replayed by operators, who never reach a tenant item', async () => {
    const item = await itemOf('dlqjob-p');
    const tenantItem = await itemOf('dlqjob-a', 'RESOLVED');
    const operators = new PlatformDeadLetters({ db: tdb.db, scheduler, clock });
    const listed = await operators.list({ status: 'OPEN' }, 50);
    expect(listed.map((row) => row.id)).toContain(item.id);
    expect(listed.map((row) => row.id)).not.toContain(tenantItem.id);
    expect(listed.find((row) => row.id === item.id)).not.toHaveProperty('originalPayload');
    expect(await operators.replay(tenantItem.id)).toEqual({ found: false });

    failing.delete('p');
    const before = runs.get('p') ?? 0;
    expect(await operators.replay(item.id)).toEqual({
      found: true,
      before: {
        id: item.id,
        sourceKind: 'JOB',
        task: 'dlq.platform',
        status: 'OPEN',
        revision: 1,
        correlationId: item.correlation_id,
      },
      result: {
        ok: true,
        dlqId: item.id,
        status: 'REPLAYING',
        revision: 2,
        jobKey: `replay:${item.id}:1`,
      },
    });
    expect(await itemOf('dlqjob-p', 'RESOLVED')).toMatchObject({
      tenant_id: null,
      replay_count: 1,
      resolved_by: `job:replay:${item.id}:1`,
    });
    expect(runs.get('p')).toBe(before + 1);
    expect(jobs.platformEvents).toContain('kernel.dlq.resolved');
    expect((await operators.list({ status: 'OPEN' }, 50)).map((row) => row.id)).not.toContain(
      item.id,
    );
  });

  it('of platform tasks are discarded by operators with a reason', async () => {
    failing.add('q');
    await withKernelTx(tdb.db, (tx) =>
      scheduler.schedule(
        tx,
        { task: 'dlq.platform', payload: { label: 'q' }, jobKey: 'dlqjob-q' },
        { correlationId: ids.next('cor') },
      ),
    );
    const item = await itemOf('dlqjob-q');
    const operators = new PlatformDeadLetters({ db: tdb.db, scheduler, clock });
    const discard = () =>
      operators.discard(item.id, {
        operator: 'oncall-ana',
        reason: 'Superseded by the nightly rebuild',
      });

    expect(await discard()).toMatchObject({
      found: true,
      before: { status: 'OPEN', revision: 1 },
      result: { ok: true, dlqId: item.id, status: 'DISCARDED', revision: 2 },
    });
    expect(await itemOf('dlqjob-q', 'DISCARDED')).toMatchObject({
      resolved_by: 'ops:oncall-ana',
      resolution_note: 'Superseded by the nightly rebuild',
    });
    expect(await discard()).toMatchObject({ result: { ok: false, reason: 'DLQ_NOT_OPEN' } });
    expect(await operators.replay(item.id)).toMatchObject({
      result: { ok: false, reason: 'DLQ_NOT_OPEN' },
    });
  });
});

/**
 * A worker that dies after the dead-letter transaction commits, before Graphile completes the
 * job, leaves it locked; the sweeper releases it and Graphile runs the same physical job again
 * (`attempts` 2). The tests call the wrapped task as Graphile would, twice.
 */
describe('a job run again after its worker died (S02-DR-093, INV-08)', () => {
  const finished: JobAttemptResult[] = [];
  const graphileTask = (key: string) => {
    const definition = tasks.get(key);
    if (definition === undefined) throw new Error(`${key} is not registered`);
    return wrapTask(definition, {
      db: tdb.db,
      scheduler,
      audit: auditWriter(),
      deadLetters: store,
      clock,
      environment: 'development',
      hooks: { onAttemptFinished: (result) => finished.push(result) },
    });
  };
  const helpers = (attempts: number) =>
    ({
      job: { id: '1', run_at: new Date(), attempts },
      abortSignal: new AbortController().signal,
    }) as unknown as JobHelpers;
  const envelope = (label: string, baseKey: string, dlqId?: string) => ({
    data: { label },
    __pos: {
      v: 1,
      tenantId: tenant,
      correlationId: ids.next('cor'),
      causationId: null,
      chainId: ids.next('cor').slice('cor_'.length),
      baseKey,
      attempt: 1,
      maxAttempts: 1,
      timeoutMs: 5_000,
      backoff: { baseMs: 1_000, capMs: 1_000 },
      queue: null,
      priority: null,
      ...(dlqId === undefined ? {} : { dlqId }),
    },
  });

  it('records, audits and hands over its dead letter once', async () => {
    failing.add('r');
    const hookedBefore = hooked.length;
    const task = graphileTask('dlq.job');
    const job = envelope('r', 'dlqjob-r');

    await task(job, helpers(1));
    await task(job, helpers(2));

    const rows = await items('job_key = $1', ['dlqjob-r']);
    expect(rows).toMatchObject([{ status: 'OPEN', attempts: 1, revision: '1' }]);
    const [item] = rows;
    expect((await audits(item!.id)).map((row) => row.action)).toEqual(['kernel.job.deadLettered']);
    expect(hooked.slice(hookedBefore)).toMatchObject([{ dlqId: item!.id }]);
    expect(
      finished.filter((r) => r.jobKey === 'dlqjob-r').map((r) => [r.outcome, r.dlqId]),
    ).toEqual([
      ['DEAD_LETTERED', item!.id],
      ['DEAD_LETTERED', item!.id],
    ]);
  });

  it('records its dead letter when the first run rolled back', async () => {
    failing.add('s');
    await graphileTask('dlq.job')(envelope('s', 'dlqjob-s'), helpers(2));
    expect(await items('job_key = $1', ['dlqjob-s'])).toMatchObject([{ status: 'OPEN' }]);
  });

  it('reopens a replayed item once', async () => {
    failing.add('t');
    await schedule('dlq.job', { label: 't' }, 'dlqjob-t');
    const item = await itemOf('dlqjob-t');
    expect(await replay(item.id)).toMatchObject({ ok: true, jobKey: `replay:${item.id}:1` });
    // The runner ran the replay, which failed again and reopened the item.
    await itemOf('dlqjob-t', 'OPEN', 3);

    // Graphile runs the replay job again, as after a crash before its completion.
    await graphileTask('dlq.job')(envelope('t', `replay:${item.id}:1`, item.id), helpers(2));

    expect(await items('job_key = $1', [`replay:${item.id}:1`])).toEqual([]);
    expect(await items('id = $1', [item.id])).toMatchObject([
      { status: 'OPEN', replay_count: 1, revision: '3' },
    ]);
    expect((await audits(item.id)).map((row) => row.action)).toEqual([
      'kernel.job.deadLettered',
      'kernel.dlq.replayFailed',
    ]);
  });
});

describe('replay refusals', () => {
  const insertItem = async (task: string, payload: unknown) => {
    const id = ids.next('dlq');
    await tdb.postgres.sql(
      `INSERT INTO kernel.dead_letter_items
         (id, tenant_id, source_kind, task, job_key, original_payload, attempts, first_failed_at,
          last_failed_at, last_error_code, last_error_class, error_fingerprint, correlation_id)
       VALUES ($1, $2, 'JOB', $3, 'dlqjob-refused', $4::jsonb, 10, now(), now(),
               'DEPENDENCY_UNAVAILABLE', 'TRANSIENT', $5, $6)`,
      [id, tenant, task, JSON.stringify(payload), `sha256:${'0'.repeat(64)}`, ids.next('cor')],
    );
    return id;
  };

  it('refuse a task this process does not know and a payload the task no longer accepts', async () => {
    const unknown = await insertItem('dlq.removed', { label: 'x' });
    const invalid = await insertItem('dlq.job', { label: 7 });
    expect(await replay(unknown)).toEqual({ ok: false, reason: 'DLQ_TASK_UNKNOWN' });
    expect(await replay(invalid)).toEqual({ ok: false, reason: 'DLQ_PAYLOAD_INVALID' });
    expect(await items('id = ANY($1::text[])', [[unknown, invalid]])).toMatchObject([
      { status: 'OPEN', revision: '1' },
      { status: 'OPEN', revision: '1' },
    ]);
  });
});

describe('dead-lettered event deliveries (S02 design §5.8)', () => {
  it('replay a stale event as IGNORED_STALE and resolve the item (E-12)', async () => {
    const runId = ids.next('run');
    const [first, second] = await writeEvents(tdb, tenant, [
      stateChanged(runId, 1),
      stateChanged(runId, 2),
    ]);
    if (first === undefined || second === undefined) throw new Error('events not written');
    const [subscription] = consumers.subscriptions();
    if (subscription === undefined) throw new Error('no subscription');
    const deliver = (eventId: PrefixedId<'obx'>) =>
      tdb.db.withTenantTx(admin(), {}, (tx) =>
        scheduler.schedule(
          tx,
          deliveryJob(subscription, { eventId, tenantId: tenant, partitionKey: runId }),
        ),
      );

    poison.add(1);
    await deliver(first);
    const item = await itemOf(`evt:dlq-board:${first}`);
    expect(item).toMatchObject({
      source_kind: 'EVENT_DELIVERY',
      task: 'pos.event.deliver',
      consumer_key: 'dlq-board',
      outbox_event_id: first,
      original_payload: {
        job: { eventId: first, consumerKey: 'dlq-board' },
        envelope: expect.objectContaining({ eventId: first }) as unknown,
      },
    });
    expect((await audits(item.id)).map((row) => row.action)).toEqual(['kernel.event.deadLettered']);

    // The newer revision is processed meanwhile; revision 1 is now stale.
    await deliver(second);
    await waitFor(async () => {
      const [row] = await projectionOf(tdb, tenant);
      return row?.revision === '2' ? row : undefined;
    });
    const runsBefore = boardRuns.length;

    expect(await replay(item.id)).toMatchObject({ ok: true, status: 'REPLAYING' });
    expect(await itemOf(`evt:dlq-board:${first}`, 'RESOLVED')).toMatchObject({ replay_count: 1 });
    expect(boardRuns).toHaveLength(runsBefore);
    expect((await ledgerOf(tdb, tenant)).filter((row) => row.dedupe_key === first)).toMatchObject([
      { status: 'IGNORED_STALE' },
    ]);
    expect(await projectionOf(tdb, tenant)).toMatchObject([{ aggregate_id: runId, revision: '2' }]);
  });
});

describe('dead-lettered processing of inbound events', () => {
  it('marks the ledger row, which a replay receives again', async () => {
    const receipt = await tdb.db.withTenantTx(admin(), {}, (tx) =>
      ledger.receive(tx, {
        source: 'FORGE_EVENT',
        consumerKey: 'forge:page-updated',
        dedupeKey: ids.next('cor'),
        eventKind: 'page-updated',
        payload: { pageId: '42' },
        payloadHash: sha256Of('page-updated'),
        correlationId: ids.next('cor'),
      }),
    );
    if (receipt.duplicate) throw new Error('fresh receipt expected');
    const inbound = () =>
      tdb.postgres.sql<{ status: string; dlq_item_id: string | null; revision: string }>(
        'SELECT status, dlq_item_id, revision::text FROM kernel.inbound_events WHERE id = $1',
        [receipt.id],
      );

    failing.add('i');
    await schedule('dlq.inbound', { label: 'i', inboundId: receipt.id }, 'dlqjob-i');
    const item = await itemOf('dlqjob-i');
    expect(item).toMatchObject({ source_kind: 'INBOUND_EVENT', inbound_event_id: receipt.id });
    expect(await inbound()).toEqual([
      { status: 'DEAD_LETTERED', dlq_item_id: item.id, revision: '2' },
    ]);
    expect((await audits(item.id)).map((row) => row.action)).toEqual([
      'kernel.inbound.deadLettered',
    ]);

    failing.delete('i');
    expect(await replay(item.id)).toMatchObject({ ok: true });
    await itemOf('dlqjob-i', 'RESOLVED');
    expect(await inbound()).toMatchObject([{ status: 'PROCESSED', dlq_item_id: item.id }]);
  });
});

describe('dead-lettered outbox fan-outs (S02 design §5.7)', () => {
  const deadLettered = async () => {
    const [eventId] = await writeEvents(tdb, tenant, [stateChanged(ids.next('run'), 1)]);
    if (eventId === undefined) throw new Error('event not written');
    await tdb.postgres.sql(
      `UPDATE kernel.outbox_events
          SET status = 'DEAD_LETTERED', attempts = 10, last_error_code = 'DEPENDENCY_UNAVAILABLE'
        WHERE id = $1`,
      [eventId],
    );
    const fanout: OutboxDeadLetterItem = {
      sourceKind: 'OUTBOX_FANOUT',
      tenantId: tenant,
      outboxEventId: eventId,
      eventType: 'ExecutionStateChanged',
      schemaVersion: 1,
      consumerKeys: ['dlq-board'],
      attempts: 10,
      lastFailedAt: clock.now(),
      lastErrorCode: 'DEPENDENCY_UNAVAILABLE',
      lastErrorClass: 'TRANSIENT',
      errorFingerprint: `sha256:${'2'.repeat(64)}`,
      correlationId: ids.next('cor'),
      dataOrigin: 'LIVE',
    };
    const record = await withKernelTx(tdb.db, (tx) => store.deadLetterEvent(tx, fanout));
    return { eventId, fanout, record };
  };
  const itemById = async (id: string) => (await items('id = $1', [id]))[0];
  const outbox = (id: string) =>
    tdb.postgres.sql<{ status: string; attempts: number }>(
      'SELECT status, attempts FROM kernel.outbox_events WHERE id = $1',
      [id],
    );

  it('replay the row through the publisher, whose publication resolves the item', async () => {
    const { eventId, record } = await deadLettered();
    expect(record).toMatchObject({ revision: 1, reopened: false });
    expect(await itemById(record.dlqId)).toMatchObject({
      source_kind: 'OUTBOX_FANOUT',
      task: 'outbox.publish',
      outbox_event_id: eventId,
      job_key: null,
      original_payload: { outboxEventId: eventId, consumerKeys: ['dlq-board'] },
    });

    expect(await replay(record.dlqId)).toEqual({
      ok: true,
      dlqId: record.dlqId,
      status: 'REPLAYING',
      revision: 2,
    });
    expect(await outbox(eventId)).toEqual([{ status: 'PENDING', attempts: 0 }]);

    const publisher = new OutboxPublisher({
      db: tdb.db,
      scheduler,
      subscriptions: new SubscriptionRegistry().seal(),
      audit: new KernelAuditWriter({
        clock,
        ids,
        payloads: new AuditPayloadRegistry(),
        strictPayloads: true,
      }),
      deadLetters: store,
      clock,
    });
    await publisher.publishOnce();

    expect(await outbox(eventId)).toMatchObject([{ status: 'PUBLISHED' }]);
    expect(await itemById(record.dlqId)).toMatchObject({
      status: 'RESOLVED',
      resolved_by: 'job:outbox.publish',
      revision: '3',
    });
    expect(await audits(record.dlqId)).toEqual([
      expect.objectContaining({ kind: 'SYSTEM', action: 'kernel.dlq.resolved' }),
    ]);
  });

  it('reopen the item when the replayed row is dead-lettered again', async () => {
    const { fanout, record } = await deadLettered();
    expect(await replay(record.dlqId)).toMatchObject({ ok: true });
    const again = await withKernelTx(tdb.db, (tx) => store.deadLetterEvent(tx, fanout));
    expect(again).toEqual({ dlqId: record.dlqId, revision: 3, reopened: true });
    expect(await itemById(record.dlqId)).toMatchObject({ status: 'OPEN', replay_count: 1 });
  });

  it('refuse a replay when the row is no longer dead-lettered', async () => {
    const { eventId, record } = await deadLettered();
    await tdb.postgres.sql("UPDATE kernel.outbox_events SET status = 'PENDING' WHERE id = $1", [
      eventId,
    ]);
    expect(await replay(record.dlqId)).toEqual({ ok: false, reason: 'DLQ_SOURCE_GONE' });
    expect(await itemById(record.dlqId)).toMatchObject({ status: 'OPEN', revision: '1' });
  });
});
