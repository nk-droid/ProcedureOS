import { fileURLToPath } from 'node:url';
import type { QueryResultRow } from 'pg';
import type { OutboxEventInput, PrefixedId, TenantId } from '@procedureos/contracts';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { SystemClock } from '../../src/clock/system-clock.js';
import { UlidGenerator } from '../../src/ids/ulid-generator.js';
import { TaskRegistry } from '../../src/jobs/define-task.js';
import { KernelJobScheduler } from '../../src/jobs/scheduler.js';
import { deliveryJobKey } from '../../src/outbox/subscriptions.js';
import { KernelOutboxWriter } from '../../src/outbox/writer.js';
import { trustedContext } from '../../src/testing/context.js';
import { createTestDatabase } from '../../src/testing/db.js';
import type { TestDatabase } from '../../src/testing/db.js';
import { WorkerProcess, startWorker } from './fixtures/child.js';
import type { WorkerEvent } from './fixtures/child.js';
import {
  COUNTER_CONSUMER,
  COUNT_COMMAND,
  COUNT_TASK,
  EFFECTS_SQL,
  EVENTS,
  countTask,
  restartPlan,
} from './fixtures/restart.js';
import type { KillPoint, Round } from './fixtures/restart.js';

/**
 * T02-039: IF-06 survives SIGKILL (S02-AC-028, NFR-REL-001, NFR-REL-003, INV-08). Each round
 * commits count jobs and events for a fresh tenant as one command would, starts a worker armed
 * with one kill point and SIGKILLs it while it holds there: mid-job, mid-delivery, mid-publish
 * (between `add_job` and commit) and mid-dead-letter, before and after each commit. A new worker
 * then recovers: its sweeper releases the dead runner's jobs, they run again, its publisher
 * publishes what was left `PENDING`. Every job and event must have exactly one effect, nothing
 * committed may be lost, and recovery must take at most 2 minutes. The workers sweep every 250 ms
 * with a 1 s stale-lock threshold instead of the minute cron (which `sweeper.test.ts` proves in
 * real time), so each round recovers in seconds.
 *
 * The plan is seeded: `POS_RESTART_SEED` replays or varies the order of the kill points and the
 * work around each target.
 */
const SEED = Number(process.env['POS_RESTART_SEED'] ?? '20261216');
const RECOVERY_BOUND_MS = 120_000;
const RESTART_WORKER = fileURLToPath(new URL('./fixtures/restart-worker.ts', import.meta.url));
const SWEEP = { SWEEP_EVERY_MS: '250', STALE_AFTER_MS: '1000' } as const;

const ids = new UlidGenerator();
const clock = new SystemClock();
const scheduler = new KernelJobScheduler({
  tasks: new TaskRegistry().register(countTask({ handler: () => Promise.resolve() })).seal(),
  ids,
});
const writer = new KernelOutboxWriter({ ids, events: EVENTS });

let tdb: TestDatabase;
const workers: WorkerProcess[] = [];

beforeAll(async () => {
  tdb = await createTestDatabase({ setupSql: [EFFECTS_SQL] });
});

afterAll(async () => {
  await tdb.stop();
});

afterEach(async () => {
  await Promise.all(workers.splice(0).map((worker) => worker.stop()));
});

type Work = {
  readonly tenantId: TenantId;
  readonly labels: readonly string[];
  readonly failing: readonly string[];
  readonly eventIds: readonly PrefixedId<'obx'>[];
  /** The job label or event ID the kill targets. */
  readonly target: string;
};

const onEvents = (point: KillPoint) =>
  point.startsWith('delivery.') || point.startsWith('publish.');

/** Commits the round's jobs and events in one tenant transaction, as one command would. */
async function commit(round: Round): Promise<Work> {
  const tenantId = ids.next('tnt');
  const ctx = trustedContext({ tenantId, correlationId: ids.next('cor') });
  const eventIds = await tdb.db.withTenantTx(ctx, {}, async (tx) => {
    for (const job of round.jobs) {
      await scheduler.schedule(tx, {
        task: COUNT_TASK,
        tenantId,
        payload: { label: job.label, ...(job.fail ? { fail: true } : {}) },
        jobKey: job.label,
      });
    }
    const events = Array.from({ length: round.events }, (): OutboxEventInput => {
      const procedureId = ids.next('prc');
      return {
        eventType: 'ProcedureCreated',
        schemaVersion: 1,
        aggregate: { type: 'procedure', id: procedureId, revision: 1 },
        data: { procedureId },
        occurredAt: clock.now(),
      };
    });
    return writer.enqueueMany(tx, events);
  });
  const labels = round.jobs.filter((job) => !job.fail).map((job) => job.label);
  const failing = round.jobs.filter((job) => job.fail).map((job) => job.label);
  const target = onEvents(round.point) ? eventIds[round.target] : round.jobs[round.target]?.label;
  if (target === undefined) throw new Error('the plan names no target');
  return { tenantId, labels, failing, eventIds, target };
}

/** The physical job running the target: the count job, or the target event's delivery. */
const targetJobKey = (point: KillPoint, work: Work) =>
  onEvents(point) ? deliveryJobKey(COUNTER_CONSUMER, work.target) : work.target;

const sql = <R extends QueryResultRow>(text: string, params: readonly unknown[] = []) =>
  tdb.postgres.sql<R>(text, [...params]);

/** Graphile keys are namespaced by tenant (`kernel.enqueue_job`). */
const storedKey = (work: Work, jobKey: string) => `${work.tenantId}:${jobKey}`;

const physicalJob = async (work: Work, jobKey: string) =>
  (
    await sql<{ locked_by: string | null; attempts: number }>(
      'SELECT locked_by, attempts FROM graphile_worker._private_jobs WHERE key = $1',
      [storedKey(work, jobKey)],
    )
  )[0];

/** Code-unit order: independent of the database collation. */
const byText =
  <T>(key: (row: T) => string) =>
  (a: T, b: T) =>
    key(a) < key(b) ? -1 : key(a) > key(b) ? 1 : 0;

const effects = async (tenantId: TenantId) =>
  (
    await sql<{ kind: string; key: string; applied: number }>(
      'SELECT kind, key, applied FROM public.proc_effects WHERE tenant_id = $1',
      [tenantId],
    )
  ).sort(byText((row) => `${row.kind}:${row.key}`));

const outboxStates = async (tenantId: TenantId) =>
  (
    await sql<{ status: string; attempts: number }>(
      'SELECT status, attempts FROM kernel.outbox_events WHERE tenant_id = $1 ORDER BY seq',
      [tenantId],
    )
  ).map((row) => `${row.status}/${String(row.attempts)}`);

const deliveryJobs = async (work: Work) =>
  (
    await sql<{ n: number }>(
      'SELECT count(*)::int AS n FROM graphile_worker._private_jobs WHERE key = ANY ($1::text[])',
      [work.eventIds.map((eventId) => storedKey(work, deliveryJobKey(COUNTER_CONSUMER, eventId)))],
    )
  )[0]?.n;

const ledger = async (tenantId: TenantId) =>
  (
    await sql<{ dedupe_key: string; status: string; delivery_count: number }>(
      `SELECT dedupe_key, status, delivery_count FROM kernel.inbound_events
        WHERE tenant_id = $1`,
      [tenantId],
    )
  ).sort(byText((row) => row.dedupe_key));

const deadLetters = async (tenantId: TenantId) =>
  (
    await sql<{ job_key: string; source_kind: string; status: string; attempts: number }>(
      `SELECT job_key, source_kind, status, attempts FROM kernel.dead_letter_items
        WHERE tenant_id = $1`,
      [tenantId],
    )
  ).sort(byText((row) => row.job_key));

const auditActions = async (tenantId: TenantId) =>
  (
    await sql<{ kind: string; action: string }>(
      'SELECT kind, action FROM kernel.audit_events WHERE tenant_id = $1 ORDER BY seq',
      [tenantId],
    )
  ).map((row) => `${row.kind}:${row.action}`);

const idempotencyKeys = async (tenantId: TenantId) =>
  (
    await sql<{ idempotency_key: string }>(
      'SELECT idempotency_key FROM kernel.idempotency_records WHERE tenant_id = $1',
      [tenantId],
    )
  )
    .map((row) => row.idempotency_key)
    .sort();

/** Work not done yet: every physical job (no cron runs here) and the tenant's unpublished rows. */
const backlog = async (tenantId: TenantId) =>
  (
    await sql<{ jobs: number; unpublished: number }>(
      `SELECT (SELECT count(*) FROM graphile_worker._private_jobs)::int AS jobs,
              (SELECT count(*) FROM kernel.outbox_events
                WHERE tenant_id = $1 AND status <> 'PUBLISHED')::int AS unpublished`,
      [tenantId],
    )
  )[0];

const sessionsOf = async (runnerId: string) =>
  (
    await sql<{ n: number }>(
      `SELECT count(*)::int AS n FROM pg_catalog.pg_stat_activity
        WHERE datname = current_database() AND application_name = $1`,
      [runnerId],
    )
  )[0]?.n;

/** What the target's own work left in the database while the worker is held at `point`. */
async function expectHeld(point: KillPoint, work: Work, runnerId: string): Promise<void> {
  const targetEffect = (await effects(work.tenantId)).find((row) => row.key === work.target);
  const targetLedger = (await ledger(work.tenantId)).find((row) => row.dedupe_key === work.target);
  const targetItems = (await deadLetters(work.tenantId)).filter(
    (row) => row.job_key === work.target,
  );
  switch (point) {
    case 'job.in-tx':
    case 'delivery.in-tx':
      expect(targetEffect).toBeUndefined();
      expect(targetLedger).toBeUndefined();
      break;
    case 'job.after-commit':
      expect(targetEffect?.applied).toBe(1);
      break;
    case 'delivery.after-commit':
      expect(targetEffect?.applied).toBe(1);
      expect(targetLedger).toMatchObject({ status: 'PROCESSED', delivery_count: 1 });
      break;
    case 'publish.after-add-job':
      // The batch added its jobs but has not committed: nothing of it is visible.
      expect(await outboxStates(work.tenantId)).toEqual(work.eventIds.map(() => 'PENDING/0'));
      expect(await deliveryJobs(work)).toBe(0);
      return;
    case 'publish.after-commit':
      expect(await outboxStates(work.tenantId)).toEqual(work.eventIds.map(() => 'PUBLISHED/0'));
      expect(await deliveryJobs(work)).toBe(work.eventIds.length);
      return;
    case 'dlq.in-tx':
      expect(targetItems).toEqual([]);
      break;
    case 'dlq.after-commit':
      expect(targetItems).toMatchObject([{ status: 'OPEN', source_kind: 'JOB' }]);
      break;
  }
  // Mid-job: the dead-to-be runner holds the target's job, at its first physical attempt.
  expect(await physicalJob(work, targetJobKey(point, work))).toEqual({
    locked_by: runnerId,
    attempts: 1,
  });
}

/** What the SIGKILL left: open transactions rolled back, the target's job still held. */
async function expectCrashed(point: KillPoint, work: Work, runnerId: string): Promise<void> {
  if (point === 'publish.after-add-job') {
    // The batch rolled back: its rows stay PENDING, no delivery job was added.
    expect(await outboxStates(work.tenantId)).toEqual(work.eventIds.map(() => 'PENDING/0'));
    expect(await deliveryJobs(work)).toBe(0);
    return;
  }
  if (point === 'publish.after-commit') return;
  expect(await physicalJob(work, targetJobKey(point, work))).toEqual({
    locked_by: runnerId,
    attempts: 1,
  });
  const targetEffect = (await effects(work.tenantId)).find((row) => row.key === work.target);
  if (point === 'job.in-tx' || point === 'delivery.in-tx') expect(targetEffect).toBeUndefined();
  if (point === 'dlq.in-tx') {
    expect((await deadLetters(work.tenantId)).filter((row) => row.job_key === work.target)).toEqual(
      [],
    );
  }
}

/** The recovering worker's report that the target's work is done. */
function targetDone(point: KillPoint, work: Work, worker: WorkerProcess): Promise<WorkerEvent> {
  const timeout = RECOVERY_BOUND_MS + 15_000;
  if (onEvents(point)) return worker.next('delivery', { eventId: work.target }, timeout);
  const outcome = point.startsWith('dlq.') ? 'DEAD_LETTERED' : 'SUCCEEDED';
  return worker.next('job.attempt', { jobKey: work.target, outcome }, timeout);
}

/** Exactly one effect per job and event, nothing lost, nothing recorded twice. */
async function expectSingleEffects(point: KillPoint, work: Work): Promise<void> {
  const expected = [
    ...work.eventIds.map((key) => ({ kind: 'event', key, applied: 1 })),
    ...work.labels.map((key) => ({ kind: 'job', key, applied: 1 })),
  ].sort(byText((row) => `${row.kind}:${row.key}`));
  expect(await effects(work.tenantId)).toEqual(expected);
  expect(await outboxStates(work.tenantId)).toEqual(work.eventIds.map(() => 'PUBLISHED/0'));

  const rows = await ledger(work.tenantId);
  expect(rows.map((row) => [row.dedupe_key, row.status])).toEqual(
    [...work.eventIds].sort().map((eventId) => [eventId, 'PROCESSED']),
  );
  for (const row of rows) {
    // A delivery that committed and was killed before its job completed is delivered again, and
    // counted as a duplicate; any other is delivered once (or, if killed while its completion was
    // in flight, twice).
    if (point === 'delivery.after-commit' && row.dedupe_key === work.target) {
      expect(row.delivery_count).toBe(2);
    } else {
      expect(row.delivery_count).toBeGreaterThanOrEqual(1);
      expect(row.delivery_count).toBeLessThanOrEqual(2);
    }
  }

  expect(await deadLetters(work.tenantId)).toEqual(
    [...work.failing].sort().map((label) => ({
      job_key: label,
      source_kind: 'JOB',
      status: 'OPEN',
      attempts: 1,
    })),
  );
  const actions = await auditActions(work.tenantId);
  expect(actions.filter((action) => action === `COMMAND:${COUNT_COMMAND}`)).toHaveLength(
    work.labels.length,
  );
  expect(actions.filter((action) => action === 'SYSTEM:kernel.job.deadLettered')).toHaveLength(
    work.failing.length,
  );
  expect(await idempotencyKeys(work.tenantId)).toEqual(
    [...work.labels].sort().map((label) => `job:${label}`),
  );
}

/** Attempts of the target's job in both workers: the killed one's and the recovery's. */
const targetRuns = (point: KillPoint, work: Work, ...procs: WorkerProcess[]): number =>
  procs
    .flatMap((proc) => proc.events)
    .filter((e) => e.event === 'job.started' && e['jobKey'] === targetJobKey(point, work)).length;

type Recovery = { readonly recoveredAfterMs: number; readonly runs: number };

async function crashAndRecover(round: Round, index: number): Promise<Recovery> {
  const work = await commit(round);
  const armed = new WorkerProcess(tdb, {
    instance: `armed-${String(index)}`,
    graceMs: 2_000,
    script: RESTART_WORKER,
    env: { ...SWEEP, CONCURRENCY: '1', KILL_POINT: round.point, KILL_TARGET: work.target },
  });
  workers.push(armed);
  const runnerId = String((await armed.next('runner', {}, 60_000))['runnerId']);
  await armed.next('kill.point', { point: round.point }, 60_000);
  await expectHeld(round.point, work, runnerId);

  const killedAt = Date.now();
  armed.kill('SIGKILL');
  expect(await armed.exited).toEqual({ code: null, signal: 'SIGKILL' });
  await expect.poll(() => sessionsOf(runnerId), { timeout: 10_000 }).toBe(0);
  await expectCrashed(round.point, work, runnerId);

  const { worker: recovery } = await startWorker(tdb, {
    instance: `recovers-${String(index)}`,
    graceMs: 2_000,
    script: RESTART_WORKER,
    env: { ...SWEEP, CONCURRENCY: '4' },
  });
  workers.push(recovery);
  const done = await targetDone(round.point, work, recovery);
  const recoveredAfterMs = Number(done['at']) - killedAt;
  if (!round.point.startsWith('publish.')) {
    // The sweeper released the dead runner's jobs; nothing else would for 4 hours (SPK-04 Q08).
    // The target's, and an earlier one's if its completion was still in flight.
    const sweep = await recovery.next('sweep');
    expect(sweep['runnerIds']).toEqual([runnerId]);
    expect(sweep['recoveredJobs']).toBeGreaterThanOrEqual(1);
  }
  await expect
    .poll(() => backlog(work.tenantId), { timeout: 60_000, interval: 100 })
    .toEqual({ jobs: 0, unpublished: 0 });
  await expectSingleEffects(round.point, work);
  if (round.point === 'job.after-commit') {
    // The re-run replayed the committed command instead of counting again.
    expect(recovery.has('count.committed', { label: work.target, replayed: true })).toBe(true);
  }
  const runs = targetRuns(round.point, work, armed, recovery);

  recovery.kill('SIGTERM');
  expect(await recovery.exited).toEqual({ code: 0, signal: null });
  return { recoveredAfterMs, runs };
}

describe(`worker restart after SIGKILL (S02-AC-028, seed ${String(SEED)})`, () => {
  restartPlan(SEED).forEach((round, index) => {
    const work = `${String(round.jobs.length)} jobs, ${String(round.events)} events`;
    it(`${round.point}: one effect per job and event, nothing lost (${work})`, async ({
      annotate,
    }) => {
      const { recoveredAfterMs, runs } = await crashAndRecover(round, index);
      await annotate(`recovered ${String(recoveredAfterMs)} ms after the SIGKILL`);
      expect(recoveredAfterMs).toBeGreaterThan(0);
      expect(recoveredAfterMs).toBeLessThanOrEqual(RECOVERY_BOUND_MS);
      // The target's job ran in the killed worker and again in the new one, with a single effect;
      // a batch killed before or after its commit had not started any delivery.
      expect(runs).toBe(round.point.startsWith('publish.') ? 1 : 2);
    });
  });
});
