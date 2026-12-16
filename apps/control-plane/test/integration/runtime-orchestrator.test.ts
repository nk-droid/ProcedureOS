import { RUNTIME_EVENTS, buildEventRegistry, formatInstant } from '@procedureos/contracts';
import type { AuditWriter, Instant, TenantId, Tx } from '@procedureos/contracts';
import {
  AuditPayloadRegistry,
  JobRunner,
  KernelAuditWriter,
  KernelJobScheduler,
  KernelOutboxWriter,
  Secret,
  SystemClock,
  TaskRegistry,
  UlidGenerator,
} from '@procedureos/kernel';
import type { DeadLetterSink, PlatformJobContext } from '@procedureos/kernel';
import { createTestDatabase, trustedContext } from '@procedureos/kernel/testing';
import type { TestDatabase } from '@procedureos/kernel/testing';
import type { ExecRun, RunId } from '@procedureos/runtime-core';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { runtimeTasks } from '../../src/modules/runtime/jobs/index.js';
import type { RuntimeAdvancer } from '../../src/modules/runtime/jobs/index.js';
import { GraphileOrchestrator } from '../../src/modules/runtime/orchestrator/graphile-orchestrator.js';
import { RuntimeStateRepository } from '../../src/modules/runtime/repo/state-repository.js';
import { RuntimeTimerRepository } from '../../src/modules/runtime/repo/timer-repository.js';
import { persistExecState } from '../../src/modules/runtime/services/persist.js';
import { AT, header, newState } from './runtime-fixtures.js';
import { contiguousMigrations } from './runtime-migrations-dir.js';

/**
 * T10-017 on a real worker: job keys make a duplicate advance run once; the recovery sweep
 * re-enqueues a run whose advance job was lost and an overdue timer; a terminal run only drops its
 * flag; a timer firing after cancellation ends `CANCELLED` and does nothing else.
 */
const ids = new UlidGenerator();
const clock = new SystemClock();
const repo = new RuntimeStateRepository(clock);
const timers = new RuntimeTimerRepository(clock);
const outbox = new KernelOutboxWriter({ ids, events: buildEventRegistry(RUNTIME_EVENTS) });
const audit: AuditWriter = { append: () => Promise.resolve(ids.next('aud')) };
const deadLetters: DeadLetterSink = {
  deadLetter: () => Promise.reject(new Error('no dead letters expected')),
  resolveReplay: () => Promise.resolve(null),
  findRecorded: () => Promise.resolve(null),
};

/** Records each advance and clears the flag, as the core loop will (T10-006). */
const advanced: string[] = [];
const advancer: RuntimeAdvancer = {
  async advance(tx, loaded) {
    advanced.push(loaded.state.run.runId);
    await repo.updateRun(tx, loaded.state.run, { ...loaded.state.run, needsAdvance: false });
  },
};

let tdb: TestDatabase;
let runner: JobRunner;
let tenant: TenantId;
const tasks = new TaskRegistry();
const scheduler = new KernelJobScheduler({ tasks, ids });
const orchestrator = new GraphileOrchestrator(scheduler);
let sweep: ReturnType<typeof runtimeTasks>['tasks'][number];

const inTenant = <T>(fn: (tx: Tx) => Promise<T>): Promise<T> =>
  tdb.db.withTenantTx(trustedContext({ tenantId: tenant, correlationId: ids.next('cor') }), {}, fn);

const nowPlus = (ms: number) => formatInstant(new Date(Date.now() + ms));

async function startRun(run: Partial<ExecRun> = {}): Promise<RunId> {
  const base = newState();
  const state = { ...base, run: { ...base.run, ...run } };
  await inTenant((tx) =>
    persistExecState(
      tx,
      { repo, audit, outbox },
      {
        header: header(tenant),
        before: null,
        result: { ok: true, state, effects: [], events: [], audits: [] },
        occurredAt: AT,
      },
    ),
  );
  return state.run.runId;
}

const cancelled: Partial<ExecRun> = {
  state: 'CANCELLED',
  terminal: { outcome: 'CANCELLED', reason: 'operator', at: AT },
  completedAt: AT,
};

const pendingKeys = async (id: string) =>
  (
    await tdb.postgres.sql<{ key: string }>(
      'SELECT key FROM graphile_worker._private_jobs WHERE key LIKE $1 ORDER BY key',
      [`%:${id}`],
      'pos_kernel',
    )
  ).map((row) => row.key);

const runRow = async (runId: string) =>
  (
    await tdb.postgres.sql<{ needs_advance: boolean }>(
      'SELECT needs_advance FROM public.execution_runs WHERE id = $1',
      [runId],
    )
  )[0];

const timerRow = async (timerId: string) =>
  (
    await tdb.postgres.sql<{ status: string; cancelled_reason: string | null }>(
      'SELECT status, cancelled_reason FROM public.runtime_timers WHERE id = $1',
      [timerId],
    )
  )[0];

async function waitFor<T>(check: () => Promise<T | undefined>, what: string): Promise<T> {
  const deadline = Date.now() + 10_000;
  for (;;) {
    const value = await check();
    if (value !== undefined) return value;
    if (Date.now() > deadline) throw new Error(`timed out waiting for ${what}`);
    await new Promise((resolve) => setTimeout(resolve, 25));
  }
}

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

async function scheduleTimer(runId: RunId, fireAt: Instant) {
  const timerId = ids.next('tmr');
  await inTenant(async (tx) => {
    await timers.insert(tx, tenant, { timerId, runId, stepId: null, kind: 'WAIT', fireAt });
    await orchestrator.scheduleTimer(tx, { tenantId: tenant, timerId, runId, fireAt });
  });
  return timerId;
}

const platformContext = (): PlatformJobContext => ({
  task: 'runtime.recovery-sweep',
  jobKey: 'runtime.recovery-sweep:test',
  attempt: 1,
  maxAttempts: 1,
  correlationId: ids.next('cor'),
  causationId: null,
  now: formatInstant(new Date()),
  signal: new AbortController().signal,
});

beforeAll(async () => {
  tdb = await createTestDatabase({ migrationsDir: contiguousMigrations() });
  tenant = ids.next('tnt');
  await tdb.postgres.sql(
    `INSERT INTO public.tenants (id, cloud_id, environment, status, provisioned_via, data_region)
     VALUES ($1, $2, 'development', 'ACTIVE', 'FIRST_INVOCATION', 'aws:us-west-2')`,
    [tenant, `cloud-${tenant.slice(4).toLowerCase()}`],
  );
  const runtime = runtimeTasks({
    db: tdb.db,
    environment: 'development',
    tenants: { listActiveTenantIds: () => Promise.resolve([tenant]) },
    repo,
    timers,
    orchestrator,
    advancer,
  });
  for (const task of runtime.tasks) tasks.register(task);
  tasks.seal();
  sweep = runtime.tasks.find((task) => task.key === 'runtime.recovery-sweep') ?? runtime.tasks[0]!;
  runner = new JobRunner({
    db: tdb.db,
    scheduler,
    audit: new KernelAuditWriter({
      clock,
      ids,
      payloads: new AuditPayloadRegistry(),
      strictPayloads: true,
    }),
    deadLetters,
    clock,
    environment: 'development',
    pools: {
      POS_ROLE: 'worker',
      POS_INSTANCE_ID: 'runtime-orchestrator-test',
      DATABASE_URL_APP: new Secret(tdb.postgres.url('pos_app')),
      DATABASE_URL_KERNEL: new Secret(tdb.postgres.url('pos_kernel')),
      DB_POOL_APP_MAX: 4,
      DB_POOL_KERNEL_MAX: 2,
      DB_SSL_MODE: 'disable',
    },
    tasks,
    queueGcIntervalMs: 0,
    shutdownAbortTimeoutMs: 1_000,
  });
  await runner.start();
});

afterAll(async () => {
  await runner.stop();
  await tdb.stop();
});

describe('runtime orchestrator and jobs (T10-017)', () => {
  it('runs a duplicate advance request once: both share the run job key', async () => {
    const runId = await startRun({ needsAdvance: true });
    await inTenant((tx) =>
      orchestrator.requestAdvance(tx, { tenantId: tenant, runId, runAt: nowPlus(750) }),
    );
    await inTenant((tx) => orchestrator.requestAdvance(tx, { tenantId: tenant, runId }));
    expect(await pendingKeys(runId)).toEqual([`${tenant}:rt:adv:${runId}`]);

    await waitFor(
      async () => ((await runRow(runId))?.needs_advance === false ? true : undefined),
      'advance',
    );
    await sleep(500);
    expect(advanced.filter((id) => id === runId)).toHaveLength(1);
    expect(await pendingKeys(runId)).toEqual([]);
  });

  it('re-enqueues a run whose advance job was lost, and an overdue timer', async () => {
    const runId = await startRun({ needsAdvance: true });
    await inTenant((tx) =>
      orchestrator.requestAdvance(tx, { tenantId: tenant, runId, runAt: nowPlus(3_600_000) }),
    );
    const lostTimer = await scheduleTimer(runId, nowPlus(3_600_000));
    // Simulated job loss: the rows survive, their jobs do not.
    await tdb.postgres.sql(
      'DELETE FROM graphile_worker._private_jobs WHERE key LIKE $1',
      [`${tenant}:rt:%`],
      'pos_kernel',
    );
    await tdb.postgres.sql(
      `UPDATE public.runtime_timers SET fire_at = now() - interval '5 minutes' WHERE id = $1`,
      [lostTimer],
    );
    expect(await pendingKeys(runId)).toEqual([]);

    await sweep.handler(platformContext(), {});

    await waitFor(
      async () => ((await runRow(runId))?.needs_advance === false ? true : undefined),
      'advance',
    );
    expect(advanced).toContain(runId);
    const timer = await waitFor(async () => {
      const row = await timerRow(lostTimer);
      return row?.status === 'SCHEDULED' ? undefined : row;
    }, 'timer');
    expect(timer.status).toBe('FIRED');
  });

  it('only drops needs_advance on a terminal run', async () => {
    const runId = await startRun({ ...cancelled, needsAdvance: true });
    await inTenant((tx) => orchestrator.requestAdvance(tx, { tenantId: tenant, runId }));

    await waitFor(
      async () => ((await runRow(runId))?.needs_advance === false ? true : undefined),
      'advance',
    );
    expect(advanced).not.toContain(runId);
  });

  it('cancels a timer that fires after the run was cancelled, and does nothing else', async () => {
    const runId = await startRun(cancelled);
    const timerId = await scheduleTimer(runId, nowPlus(0));

    const timer = await waitFor(async () => {
      const row = await timerRow(timerId);
      return row?.status === 'SCHEDULED' ? undefined : row;
    }, 'timer');
    expect(timer).toEqual({ status: 'CANCELLED', cancelled_reason: 'RUN_TERMINAL' });
    await sleep(300);
    expect(await pendingKeys(runId)).toEqual([]);
    expect(advanced).not.toContain(runId);
    expect((await runRow(runId))?.needs_advance).toBe(false);
  });
});
