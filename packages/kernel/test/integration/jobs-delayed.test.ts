import { formatInstant } from '@procedureos/contracts';
import type { TrustedContext, Tx } from '@procedureos/contracts';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { z } from 'zod';
import { txClient } from '../../src/db/tx.js';
import { TaskRegistry, defineTask } from '../../src/jobs/define-task.js';
import type { TenantJobContext } from '../../src/jobs/define-task.js';
import { trustedContext } from '../../src/testing/context.js';
import { createTestDatabase } from '../../src/testing/db.js';
import type { TestDatabase } from '../../src/testing/db.js';
import { ids, sleep, startRunner, waitFor } from './fixtures/jobs.js';
import type { JobHarness } from './fixtures/jobs.js';

/** T02-033: delayed jobs on the worker runner (S02-AC-030, S02-DR-089, DL-006). */
let tdb: TestDatabase;
let jobs: JobHarness;
const tenant = ids.next('tnt');

type Run = {
  readonly label: string;
  readonly startedAt: number;
  readonly endedAt: number;
  readonly ctx: Omit<TenantJobContext, 'signal' | 'withTenantTx'>;
  readonly boundTenant: string | undefined;
};
const runs: Run[] = [];

const Payload = z.strictObject({ label: z.string(), holdMs: z.number().int().optional() });

async function record(ctx: TenantJobContext, payload: z.output<typeof Payload>): Promise<void> {
  const startedAt = Date.now();
  const rows = await ctx.withTenantTx(async (tx) => {
    const result = await txClient(tx).query<{ tenant: string }>(
      "SELECT current_setting('app.tenant_id') AS tenant",
    );
    return result.rows;
  });
  if (payload.holdMs !== undefined) await sleep(payload.holdMs);
  runs.push({
    label: payload.label,
    startedAt,
    endedAt: Date.now(),
    ctx: {
      task: ctx.task,
      jobKey: ctx.jobKey,
      attempt: ctx.attempt,
      maxAttempts: ctx.maxAttempts,
      correlationId: ctx.correlationId,
      causationId: ctx.causationId,
      now: ctx.now,
      tenantId: ctx.tenantId,
      trusted: ctx.trusted,
    },
    boundTenant: rows[0]?.tenant,
  });
}

const tasks = new TaskRegistry()
  .register(
    defineTask({ key: 'delayed.record', payload: Payload, scope: 'TENANT', handler: record }),
  )
  .register(
    defineTask({
      key: 'delayed.serial',
      payload: Payload,
      scope: 'TENANT',
      queue: 'delayed-serial',
      handler: record,
    }),
  )
  .seal();

const context = (overrides: Partial<TrustedContext> = {}) =>
  trustedContext({
    tenantId: tenant,
    correlationId: ids.next('cor'),
    causationId: 'cmd_cause_1',
    ...overrides,
  });

const schedule = (
  label: string,
  options: { runAt?: number; jobKey?: string; holdMs?: number; ctx?: TrustedContext } = {},
) =>
  tdb.db.withTenantTx(options.ctx ?? context(), {}, (tx: Tx) =>
    jobs.scheduler.schedule(tx, {
      task: options.holdMs === undefined ? 'delayed.record' : 'delayed.serial',
      payload: { label, ...(options.holdMs === undefined ? {} : { holdMs: options.holdMs }) },
      tenantId: tenant,
      ...(options.runAt === undefined ? {} : { runAt: formatInstant(new Date(options.runAt)) }),
      ...(options.jobKey === undefined ? {} : { jobKey: options.jobKey }),
    }),
  );

const runOf = (label: string) =>
  waitFor(() => runs.find((run) => run.label === label), 10_000, `job ${label}`);

const pending = async () =>
  tdb.postgres.sql<{ key: string | null }>(
    'SELECT key FROM graphile_worker._private_jobs',
    [],
    'pos_kernel',
  );

beforeAll(async () => {
  tdb = await createTestDatabase();
  jobs = await startRunner(tdb.postgres, tdb.db, tasks);
});

afterAll(async () => {
  await jobs.runner.stop();
  await tdb.stop();
});

beforeEach(() => {
  runs.length = 0;
});

describe('delayed jobs (S02-AC-030)', () => {
  it('never start before runAt and start within 2 s of it at idle', async () => {
    const now = Date.now();
    const due = [
      ['delay-700', now + 700],
      ['delay-1300', now + 1_300],
      ['delay-2100', now + 2_100],
    ] as const;
    for (const [label, runAt] of due) await schedule(label, { runAt });
    for (const [label, runAt] of due) {
      const run = await runOf(label);
      expect(run.startedAt).toBeGreaterThanOrEqual(runAt);
      expect(run.startedAt - runAt).toBeLessThanOrEqual(2_000);
    }
    const finished = jobs.log.finished.filter((r) => r.task === 'delayed.record');
    expect(finished.map((r) => r.outcome)).toEqual(['SUCCEEDED', 'SUCCEEDED', 'SUCCEEDED']);
    for (const result of finished) expect(result.pickupDelayMs).toBeLessThanOrEqual(2_000);
  });

  it('runs a job whose runAt has passed at once', async () => {
    const scheduledAt = Date.now();
    await schedule('overdue', { runAt: scheduledAt - 3_600_000 });
    const run = await runOf('overdue');
    expect(run.startedAt - scheduledAt).toBeLessThan(1_000);
  });

  it('runs one job for a key scheduled twice', async () => {
    const runAt = Date.now() + 500;
    await schedule('first', { runAt, jobKey: 'timer:once' });
    await schedule('second', { runAt, jobKey: 'timer:once' });
    await runOf('second');
    await sleep(1_500);
    expect(runs.map((run) => run.label)).toEqual(['second']);
    expect(await pending()).toEqual([]);
  });
});

describe('job context', () => {
  it('carries tenant, correlation and causation from the scheduling request', async () => {
    const ctx = context({ causationId: 'cmd_origin' });
    await schedule('context', { ctx, jobKey: 'ctx-job' });
    const run = await runOf('context');
    expect(run.ctx).toMatchObject({
      task: 'delayed.record',
      jobKey: 'ctx-job',
      attempt: 1,
      maxAttempts: 10,
      tenantId: tenant,
      correlationId: ctx.correlationId,
      causationId: 'cmd_origin',
      trusted: {
        tenantId: tenant,
        installationId: ctx.installationId,
        cloudId: ctx.cloudId,
        environment: 'development',
        principal: { type: 'SYSTEM_JOB', jobKey: 'ctx-job' },
        surface: 'WORKER',
        tokens: { user: false, app: false },
        correlationId: ctx.correlationId,
        causationId: 'cmd_origin',
      },
    });
    expect(run.boundTenant).toBe(tenant);
    expect(jobs.log.started.find((a) => a.jobKey === 'ctx-job')).toMatchObject({
      tenantId: tenant,
      correlationId: ctx.correlationId,
      attempt: 1,
      queue: null,
    });
  });
});

describe('named queues (DL-006)', () => {
  it('runs the jobs of one queue one at a time and collects the drained queue', async () => {
    await schedule('serial-1', { holdMs: 300 });
    await schedule('serial-2', { holdMs: 300 });
    const [one, two] = [await runOf('serial-1'), await runOf('serial-2')];
    const [first, second] = one.startedAt <= two.startedAt ? [one, two] : [two, one];
    expect(second.startedAt).toBeGreaterThanOrEqual(first.endedAt);

    await waitFor(async () => ((await pending()).length === 0 ? true : undefined));
    await jobs.runner.collectQueues();
    const queues = await tdb.postgres.sql(
      "SELECT 1 FROM graphile_worker._private_job_queues WHERE queue_name = 'delayed-serial'",
      [],
      'pos_kernel',
    );
    expect(queues).toEqual([]);
  });
});
