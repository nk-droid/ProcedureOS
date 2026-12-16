import type { ContinuationRef, Principal, Tx } from '@procedureos/contracts';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { z } from 'zod';
import { txClient, withKernelTx } from '../../src/db/tx.js';
import type { Database } from '../../src/db/tx.js';
import { PermanentError } from '../../src/errors/permanent-error.js';
import { MIN_RETRY_DELAY_MS, backoffCeilingMs } from '../../src/jobs/backoff.js';
import { TaskRegistry, defineTask } from '../../src/jobs/define-task.js';
import type { DeadLetterItem, TaskSpec, TaskScope } from '../../src/jobs/define-task.js';
import { KernelJobScheduler } from '../../src/jobs/scheduler.js';
import type { JobRetry } from '../../src/jobs/scheduler.js';
import { trustedContext } from '../../src/testing/context.js';
import { createTestDatabase } from '../../src/testing/db.js';
import type { TestDatabase } from '../../src/testing/db.js';
import { ids, jobDatabase, sleep, startRunner, waitFor } from './fixtures/jobs.js';
import type { JobHarness } from './fixtures/jobs.js';

/** T02-034: task wrapper retries, timeouts and dead letters (S02-AC-031, S02-DR-087/088). */
let tdb: TestDatabase;
let jobs: JobHarness;
const tenant = ids.next('tnt');
const backoff = { baseMs: 1_000, capMs: 1_500 };
const Payload = z.strictObject({ label: z.string() });

/** Fails `reschedule` while `failures` is positive; Graphile's physical retry takes over. */
class FlakyScheduler extends KernelJobScheduler {
  failures = 0;

  override async reschedule(tx: Tx, retry: JobRetry): Promise<void> {
    if (this.failures > 0) {
      this.failures -= 1;
      throw new Error('retry store unavailable');
    }
    await super.reschedule(tx, retry);
  }
}

const attempts = new Map<string, number[]>();
const identities: {
  attempt: number;
  principal: Principal;
  continuationOf: ContinuationRef | undefined;
}[] = [];
const hookItems: DeadLetterItem[] = [];
const seen = (label: string, attempt: number) => {
  attempts.set(label, [...(attempts.get(label) ?? []), attempt]);
};

const task = <S extends TaskScope>(
  key: string,
  scope: S,
  handler: TaskSpec<typeof Payload, S>['handler'],
  extra: Partial<TaskSpec<typeof Payload, S>> = {},
) =>
  defineTask<typeof Payload, S>({
    key,
    payload: Payload,
    scope,
    backoff,
    handler,
    onDeadLetter: (_tx, item) => {
      hookItems.push(item);
      return Promise.resolve();
    },
    ...extra,
  });

const tasks = new TaskRegistry()
  .register(
    task(
      'retry.flaky',
      'TENANT',
      (ctx, p) => {
        seen(p.label, ctx.attempt);
        return Promise.reject(new Error('downstream refused'));
      },
      { maxAttempts: 3 },
    ),
  )
  .register(
    task(
      'retry.permanent',
      'TENANT',
      (ctx, p) => {
        seen(p.label, ctx.attempt);
        return Promise.reject(new PermanentError('VALIDATION_FAILED', 'bad input'));
      },
      { maxAttempts: 5 },
    ),
  )
  .register(
    task(
      'retry.foreign',
      'TENANT',
      (ctx, p) => {
        seen(p.label, ctx.attempt);
        // A row for another tenant: RLS refuses it, and will on every retry.
        return ctx.withTenantTx(async (tx) => {
          await txClient(tx).query(
            'INSERT INTO public.it_retry_notes (tenant_id, note) VALUES ($1, $2)',
            [ids.next('tnt'), p.label],
          );
        });
      },
      { maxAttempts: 5 },
    ),
  )
  .register(
    task('retry.platform', 'PLATFORM', (ctx, p) => {
      seen(p.label, ctx.attempt);
      return Promise.reject(new PermanentError('CONFLICT', 'never heals'));
    }),
  )
  .register(
    task(
      'retry.identity',
      'TENANT',
      (ctx, p) => {
        seen(p.label, ctx.attempt);
        const { principal, continuationOf } = ctx.trusted;
        identities.push({ attempt: ctx.attempt, principal, continuationOf });
        return ctx.attempt === 1 ? Promise.reject(new Error('first try fails')) : Promise.resolve();
      },
      { maxAttempts: 2 },
    ),
  )
  .register(
    task(
      'retry.handoff',
      'TENANT',
      (ctx, p) => {
        seen(p.label, ctx.attempt);
        return ctx.attempt === 1 ? Promise.reject(new Error('first try fails')) : Promise.resolve();
      },
      { maxAttempts: 2 },
    ),
  )
  .seal();
const scheduler = new FlakyScheduler({ tasks, ids });

/** A tenant table for `retry.foreign`. */
const NOTES_SQL = `
  CREATE TABLE public.it_retry_notes (tenant_id text NOT NULL, note text NOT NULL);
  SELECT kernel.apply_tenant_rls('public.it_retry_notes');
  SELECT kernel.apply_mutable('public.it_retry_notes');`;

const context = () =>
  trustedContext({ tenantId: tenant, correlationId: ids.next('cor'), causationId: 'cmd_retry' });

const schedule = (taskKey: string, label: string, jobKey: string, ctx = context()) =>
  tdb.db.withTenantTx(ctx, {}, (tx) =>
    scheduler.schedule(tx, {
      task: taskKey,
      payload: { label },
      tenantId: tenant,
      jobKey,
    }),
  );

const physical = (key: string) =>
  tdb.postgres.sql<{ key: string; run_at: Date; attempts: number; last_error: string | null }>(
    'SELECT key, run_at, attempts, last_error FROM graphile_worker._private_jobs WHERE key = $1',
    [key],
    'pos_kernel',
  );

const outcome = (jobKey: string, wanted: string, count = 1) =>
  waitFor(
    () => {
      const found = jobs.log.of(jobKey).filter((r) => r.outcome === wanted);
      return found.length >= count ? found : undefined;
    },
    15_000,
    `${jobKey} ${wanted}`,
  );

beforeAll(async () => {
  tdb = await createTestDatabase({ setupSql: [NOTES_SQL] });
  jobs = await startRunner(tdb.postgres, tdb.db, tasks, { scheduler });
});

afterAll(async () => {
  await jobs.runner.stop();
  await tdb.stop();
});

describe('logical retries (S02-DR-087)', () => {
  it('retries a transient failure as <key>#a<n> with bounded backoff, then dead-letters it (S02-AC-031)', async () => {
    const ctx = context();
    await schedule('retry.flaky', 'flaky', 'flaky-1', ctx);

    const [retry1] = await outcome('flaky-1', 'RETRY_SCHEDULED');
    const [a2] = await physical(`${tenant}:flaky-1#a2`);
    expect(a2).toMatchObject({ attempts: 0, last_error: null });

    const [dead] = await outcome('flaky-1', 'DEAD_LETTERED');
    expect(attempts.get('flaky')).toEqual([1, 2, 3]);
    const results = jobs.log.of('flaky-1');
    expect(results.map((r) => [r.attempt, r.outcome, r.errorClass])).toEqual([
      [1, 'RETRY_SCHEDULED', 'TRANSIENT'],
      [2, 'RETRY_SCHEDULED', 'TRANSIENT'],
      [3, 'DEAD_LETTERED', 'TRANSIENT'],
    ]);
    for (const result of results.slice(0, 2)) {
      const bound = Math.max(MIN_RETRY_DELAY_MS, backoffCeilingMs(result.attempt, backoff));
      expect(result.retryDelayMs).toBeGreaterThanOrEqual(MIN_RETRY_DELAY_MS);
      expect(result.retryDelayMs).toBeLessThanOrEqual(bound);
    }
    expect(retry1?.retryDelayMs).toBe(MIN_RETRY_DELAY_MS);
    // Each retry waited for its delay.
    const starts = jobs.log.started.filter((a) => a.jobKey === 'flaky-1');
    expect(starts.map((a) => a.attempt)).toEqual([1, 2, 3]);
    expect(dead?.errorCode).toBe('INTERNAL_ERROR');

    const item = jobs.deadLetters.items.find((i) => i.jobKey === 'flaky-1');
    expect(item).toMatchObject({
      sourceKind: 'JOB',
      task: 'retry.flaky',
      tenantId: tenant,
      payload: { label: 'flaky' },
      attempts: 3,
      lastErrorCode: 'INTERNAL_ERROR',
      lastErrorClass: 'TRANSIENT',
      correlationId: ctx.correlationId,
      causationId: 'cmd_retry',
    });
    expect(item?.errorFingerprint).toMatch(/^sha256:[0-9a-f]{64}$/);
    expect(Date.parse(item?.firstFailedAt ?? '')).toBeLessThan(
      Date.parse(item?.lastFailedAt ?? ''),
    );
    // The hook sees the item as recorded.
    expect(hookItems).toContainEqual({
      ...item,
      dlqId: expect.stringMatching(/^dlq_/) as string,
      revision: 1,
      reopened: false,
    });

    const audit = await tdb.postgres.sql(
      `SELECT kind, action, result, error_code, principal_type, principal_ref, surface,
              correlation_id, causation_id
         FROM kernel.audit_events WHERE tenant_id = $1 AND action = 'kernel.job.deadLettered'
          AND principal_ref = 'SYSTEM_JOB:flaky-1'`,
      [tenant],
    );
    expect(audit).toEqual([
      {
        kind: 'SYSTEM',
        action: 'kernel.job.deadLettered',
        result: 'ERROR',
        error_code: 'INTERNAL_ERROR',
        principal_type: 'SYSTEM_JOB',
        principal_ref: 'SYSTEM_JOB:flaky-1',
        surface: 'WORKER',
        correlation_id: ctx.correlationId,
        causation_id: 'cmd_retry',
      },
    ]);
    await waitFor(async () =>
      (await physical(`${tenant}:flaky-1#a3`)).length === 0 ? true : undefined,
    );
  });

  it('dead-letters a PermanentError on the first attempt', async () => {
    await schedule('retry.permanent', 'permanent', 'perm-1');
    const [dead] = await outcome('perm-1', 'DEAD_LETTERED');
    expect(attempts.get('permanent')).toEqual([1]);
    expect(dead).toMatchObject({
      attempt: 1,
      maxAttempts: 5,
      errorClass: 'PERMANENT',
      errorCode: 'PERMANENT:VALIDATION_FAILED',
    });
    expect(jobs.deadLetters.items.find((i) => i.jobKey === 'perm-1')).toMatchObject({
      attempts: 1,
      lastErrorClass: 'PERMANENT',
      lastErrorCode: 'PERMANENT:VALIDATION_FAILED',
    });
    const [audit] = await tdb.postgres.sql(
      "SELECT error_code FROM kernel.audit_events WHERE principal_ref = 'SYSTEM_JOB:perm-1'",
    );
    expect(audit).toEqual({ error_code: 'VALIDATION_FAILED' });
  });

  it('dead-letters a write refused for a violated invariant on the first attempt (S02-AC-022)', async () => {
    await schedule('retry.foreign', 'foreign', 'foreign-1');
    const [dead] = await outcome('foreign-1', 'DEAD_LETTERED');
    expect(attempts.get('foreign')).toEqual([1]);
    expect(dead).toMatchObject({
      attempt: 1,
      maxAttempts: 5,
      errorClass: 'PERMANENT',
      errorCode: 'INTERNAL_ERROR',
    });
    expect(jobs.log.invariants).toContain('pg.rls_violation');
    expect(await tdb.postgres.sql('SELECT * FROM public.it_retry_notes')).toEqual([]);
  });

  it('dead-letters platform jobs on a kernel transaction and reports the audit event', async () => {
    await withKernelTx(tdb.db, (tx) =>
      scheduler.schedule(
        tx,
        { task: 'retry.platform', payload: { label: 'platform' }, jobKey: 'plat-1' },
        { correlationId: ids.next('cor') },
      ),
    );
    await outcome('plat-1', 'DEAD_LETTERED');
    expect(jobs.deadLetters.items.find((i) => i.jobKey === 'plat-1')).toMatchObject({
      tenantId: null,
      lastErrorCode: 'PERMANENT:CONFLICT',
    });
    expect(jobs.platformEvents).toContain('kernel.job.deadLettered');
    expect(hookItems.map((i) => i.jobKey)).toContain('plat-1');
  });

  it('falls back to Graphile’s physical retry when scheduling the retry fails', async () => {
    scheduler.failures = 1;
    await schedule('retry.handoff', 'handoff', 'handoff-1');
    const [failed] = await outcome('handoff-1', 'PHYSICAL_RETRY');
    expect(failed).toMatchObject({ attempt: 1, errorClass: 'TRANSIENT' });
    const [job] = await waitFor(async () => {
      const rows = await physical(`${tenant}:handoff-1`);
      return (rows[0]?.last_error ?? null) === null ? undefined : rows;
    });
    expect(job).toMatchObject({ attempts: 1, last_error: 'job retry hand-off failed' });

    await outcome('handoff-1', 'SUCCEEDED');
    expect(attempts.get('handoff')).toEqual([1, 1, 2]);
    expect(jobs.log.of('handoff-1').map((r) => [r.attempt, r.outcome])).toEqual([
      [1, 'PHYSICAL_RETRY'],
      [1, 'RETRY_SCHEDULED'],
      [2, 'SUCCEEDED'],
    ]);
    expect(jobs.deadLetters.items.find((i) => i.jobKey === 'handoff-1')).toBeUndefined();
  });
});

describe('job identity (S03-DR-044)', () => {
  it('acts for the scheduling user and keeps the continuation across logical attempts', async () => {
    const ctx = context();
    const continuationOf: ContinuationRef = {
      command: 'applyMigration',
      auditEventId: ids.next('aud'),
      correlationId: ctx.correlationId,
    };
    await tdb.db.withTenantTx(ctx, {}, (tx) =>
      scheduler.schedule(tx, {
        ...scheduler.prepare({
          task: 'retry.identity',
          payload: { label: 'identity' },
          tenantId: tenant,
          jobKey: 'identity-1',
        }),
        continuationOf,
      }),
    );
    await outcome('identity-1', 'SUCCEEDED');
    const principal = { type: 'SYSTEM_JOB', jobKey: 'identity-1', onBehalfOf: 'account-0001' };
    expect(identities).toEqual([
      { attempt: 1, principal, continuationOf },
      { attempt: 2, principal, continuationOf },
    ]);
  });
});

describe('timeouts (S02-DR-088)', () => {
  let db: Database;
  let hung: JobHarness;
  const holding: string[] = [];

  const hangTasks = new TaskRegistry()
    .register(
      task(
        'retry.hang',
        'TENANT',
        async (ctx, p) => {
          seen(p.label, ctx.attempt);
          // Ignores its signal; the transaction helper still sees it.
          await ctx.withTenantTx(async () => {
            holding.push(p.label);
            await new Promise(() => undefined);
          });
        },
        { maxAttempts: 2, timeoutMs: 300 },
      ),
    )
    .register(
      task(
        'retry.sleepy',
        'TENANT',
        async (ctx, p) => {
          seen(p.label, ctx.attempt);
          await sleep(5_000);
        },
        { maxAttempts: 1, timeoutMs: 300 },
      ),
    )
    .seal();
  const hangScheduler = new KernelJobScheduler({ tasks: hangTasks, ids });

  beforeAll(async () => {
    // One app connection: a leaked one would block the hand-off and the check below.
    db = jobDatabase(tdb.postgres, 1);
    hung = await startRunner(tdb.postgres, db, hangTasks, { scheduler: hangScheduler });
  });

  afterAll(async () => {
    await hung.runner.stop();
    await db.end();
  });

  const scheduleHang = (taskKey: string, label: string, jobKey: string) =>
    db.withTenantTx(context(), {}, (tx) =>
      hangScheduler.schedule(tx, {
        task: taskKey,
        payload: { label },
        tenantId: tenant,
        jobKey,
      }),
    );

  it('ends the attempt at the timeout and releases the connection the handler held', async () => {
    await scheduleHang('retry.hang', 'hang', 'hang-1');
    const [timedOut] = await waitFor(
      () => {
        const found = hung.log.of('hang-1').filter((r) => r.outcome === 'RETRY_SCHEDULED');
        return found.length > 0 ? found : undefined;
      },
      10_000,
      'hang-1 retry',
    );
    expect(timedOut).toMatchObject({
      attempt: 1,
      errorClass: 'TIMEOUT',
      errorCode: 'TASK_TIMEOUT',
    });
    expect(timedOut?.durationMs).toBeGreaterThanOrEqual(290);
    expect(timedOut?.durationMs).toBeLessThan(1_500);
    expect(holding).toContain('hang');

    const started = Date.now();
    const rows = await db.withTenantTx(context(), {}, async (tx) => {
      const result = await txClient(tx).query<{ one: number }>('SELECT 1 AS one');
      return result.rows;
    });
    expect(rows).toEqual([{ one: 1 }]);
    expect(Date.now() - started).toBeLessThan(500);

    const dead = await waitFor(
      () => hung.deadLetters.items.find((i) => i.jobKey === 'hang-1'),
      10_000,
      'hang-1 dead letter',
    );
    expect(dead).toMatchObject({
      attempts: 2,
      lastErrorClass: 'TIMEOUT',
      lastErrorCode: 'TASK_TIMEOUT',
    });
  });

  it('resolves after the timeout when the handler ignores the abort', async () => {
    await scheduleHang('retry.sleepy', 'sleepy', 'sleepy-1');
    const dead = await waitFor(
      () => hung.log.of('sleepy-1').find((r) => r.outcome === 'DEAD_LETTERED'),
      10_000,
      'sleepy-1 dead letter',
    );
    expect(dead.errorClass).toBe('TIMEOUT');
    expect(dead.durationMs).toBeLessThan(1_500);
    await waitFor(async () =>
      (await physical(`${tenant}:sleepy-1`)).length === 0 ? true : undefined,
    );
  });
});
