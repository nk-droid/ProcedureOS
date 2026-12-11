import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { makeWorkerUtils, parseCrontab, run, runMigrations } from 'graphile-worker';
import type { Runner, Task } from 'graphile-worker';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { silentLogger, sleep, Spk04Env, waitFor } from './harness.js';

/**
 * SPK-04 — Graphile Worker verification (T02-029, S02-AC-051). Each test asserts the observed
 * behavior and records it as offline evidence. OFFLINE_FIXTURE: local Docker PostgreSQL 16;
 * the hosted repeat (ECS task stop) is a separate step with S22.
 */
const env = new Spk04Env();

const TRANSFER_OWNERSHIP_SQL = `
DO $$
DECLARE r record;
BEGIN
  -- ALTER ... OWNER needs CREATE on the schema for the new owner.
  EXECUTE 'GRANT CREATE ON SCHEMA graphile_worker TO pos_kernel';
  FOR r IN SELECT c.relname, c.relkind FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
           WHERE n.nspname = 'graphile_worker' AND c.relkind IN ('r', 'p', 'v')
  LOOP
    EXECUTE format('ALTER %s graphile_worker.%I OWNER TO pos_kernel', CASE r.relkind WHEN 'v' THEN 'VIEW' ELSE 'TABLE' END, r.relname);
  END LOOP;
  FOR r IN SELECT c.relname FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
           WHERE n.nspname = 'graphile_worker' AND c.relkind = 'S'
             AND NOT EXISTS (SELECT 1 FROM pg_depend d WHERE d.objid = c.oid AND d.deptype IN ('a', 'i'))
  LOOP
    EXECUTE format('ALTER SEQUENCE graphile_worker.%I OWNER TO pos_kernel', r.relname);
  END LOOP;
  FOR r IN SELECT p.oid::regprocedure AS sig FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
           WHERE n.nspname = 'graphile_worker'
  LOOP
    EXECUTE format('ALTER FUNCTION %s OWNER TO pos_kernel', r.sig);
  END LOOP;
  FOR r IN SELECT t.typname FROM pg_type t JOIN pg_namespace n ON n.oid = t.typnamespace
           WHERE n.nspname = 'graphile_worker' AND t.typtype IN ('c', 'e', 'd')
             AND NOT EXISTS (SELECT 1 FROM pg_class c WHERE c.reltype = t.oid AND c.relkind <> 'c')
  LOOP
    EXECUTE format('ALTER TYPE graphile_worker.%I OWNER TO pos_kernel', r.typname);
  END LOOP;
  -- Schema last: pos_migrator holds pos_kernel WITH INHERIT FALSE (bootstrap), so once the schema
  -- belongs to pos_kernel it can no longer reach the objects inside it.
  EXECUTE 'ALTER SCHEMA graphile_worker OWNER TO pos_kernel';
END
$$;`;

type JobRow = {
  id: string;
  task_identifier: string;
  payload: Record<string, unknown>;
  run_at: Date;
  attempts: number;
  max_attempts: number;
  last_error: string | null;
  locked_at: Date | null;
  locked_by: string | null;
  key: string | null;
};

const jobs = async (where = 'true', params: unknown[] = []): Promise<JobRow[]> =>
  // The public graphile_worker.jobs view omits payload (Q01), so the spike reads the private tables.
  env.sql<JobRow>(
    `select * from (select j.id::text as id, t.identifier as task_identifier, j.payload, j.run_at, j.attempts, j.max_attempts, j.last_error, j.locked_at, j.locked_by, j.key
       from graphile_worker._private_jobs j join graphile_worker._private_tasks t on t.id = j.task_id) x where ${where} order by id::bigint`,
    params,
  );

const runners = new Set<Runner>();

async function startRunner(
  taskList: Record<string, Task>,
  opts: {
    concurrency?: number;
    appName?: string;
    crontab?: string;
    completeJobBatchDelay?: number;
  } = {},
): Promise<Runner> {
  const pgPool = env.pool('pos_kernel', opts.appName ?? 'pos-worker-test');
  const runner = await run({
    pgPool,
    concurrency: opts.concurrency ?? 2,
    noHandleSignals: true,
    pollInterval: 200,
    logger: silentLogger,
    taskList,
    ...(opts.crontab === undefined ? {} : { parsedCronItems: parseCrontab(opts.crontab) }),
    ...(opts.completeJobBatchDelay === undefined
      ? {}
      : { preset: { worker: { completeJobBatchDelay: opts.completeJobBatchDelay } } }),
  });
  runners.add(runner);
  const stop = runner.stop.bind(runner);
  runner.stop = async () => {
    runners.delete(runner);
    await stop();
    await env.releasePool(pgPool);
  };
  return runner;
}

beforeAll(async () => {
  await env.start();
  // Kernel role runs the worker; grants per S02 design §3 (to be confirmed by Q04).
  await env.sql(
    `
    GRANT USAGE ON SCHEMA graphile_worker TO pos_kernel;
    GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA graphile_worker TO pos_kernel;
    GRANT USAGE, SELECT ON ALL SEQUENCES IN SCHEMA graphile_worker TO pos_kernel;
    GRANT EXECUTE ON ALL FUNCTIONS IN SCHEMA graphile_worker TO pos_kernel;
    CREATE TABLE public.spike_domain (id int PRIMARY KEY);
    GRANT SELECT, INSERT ON public.spike_domain TO pos_app;
  `,
    [],
    'pos_migrator',
  );
});

afterAll(async () => {
  await Promise.all([...runners].map((r) => r.stop().catch(() => undefined)));
  await env.stop();
});

describe('SPK-04 Graphile Worker', () => {
  it('Q10 job table/view names and API installed by pos_migrator', async () => {
    const fns = await env.sql<{ proname: string; prosecdef: boolean }>(
      "select p.proname, p.prosecdef from pg_proc p join pg_namespace n on n.oid = p.pronamespace where n.nspname = 'graphile_worker' order by 1",
    );
    const names = fns.map((f) => f.proname);
    for (const fn of [
      'add_job',
      'add_jobs',
      'remove_job',
      'complete_jobs',
      'force_unlock_workers',
      'permanently_fail_jobs',
      'reschedule_jobs',
    ]) {
      expect(names).toContain(fn);
    }
    const views = await env.sql<{ table_name: string }>(
      "select table_name from information_schema.views where table_schema = 'graphile_worker'",
    );
    const tables = await env.sql<{ tablename: string }>(
      "select tablename from pg_tables where schemaname = 'graphile_worker' order by 1",
    );
    const viewColumns = await env.sql<{ column_name: string }>(
      "select column_name from information_schema.columns where table_schema = 'graphile_worker' and table_name = 'jobs' order by ordinal_position",
    );
    expect(viewColumns.map((c) => c.column_name)).not.toContain('payload');
    const owner = await env.sql<{ nspowner: string }>(
      "select pg_get_userbyid(nspowner) as nspowner from pg_namespace where nspname = 'graphile_worker'",
    );
    expect(owner[0]?.nspowner).toBe('pos_migrator');
    env.record({
      q: 'Q10',
      question:
        'Version pin; schema install/upgrade as pos_migrator; API functions; job view names (S02 design §3, getBackgroundJobHealth)',
      outcome: 'PARTIAL',
      observed: {
        schemaOwner: owner[0]?.nspowner,
        functions: fns.map((f) => `${f.proname}${f.prosecdef ? ' (SECURITY DEFINER)' : ''}`),
        views: views.map((v) => v.table_name),
        jobsViewColumns: viewColumns.map((c) => c.column_name),
        jobsViewHasPayload: false,
        designImpact:
          "getBackgroundJobHealth cannot filter graphile_worker.jobs by payload->>'tenantId' (view has no payload); read _private_jobs as the owner role (pos_kernel) or store tenantId in a kernel job ledger.",
        tables: tables.map((t) => t.tablename),
        addJobsAvailable: names.includes('add_jobs'),
      },
    });
  });

  it('Q03 add_job with EXECUTE-only grants for pos_app', async () => {
    await env.sql(
      `
      REVOKE ALL ON ALL FUNCTIONS IN SCHEMA graphile_worker FROM PUBLIC;
      GRANT USAGE ON SCHEMA graphile_worker TO pos_app;
      GRANT EXECUTE ON FUNCTION graphile_worker.add_job(text, json, text, timestamptz, integer, text, integer, text[], text) TO pos_app;
    `,
      [],
      'pos_migrator',
    );
    let error = '';
    try {
      await env.sql("select graphile_worker.add_job('spk_noop', '{}'::json)", [], 'pos_app');
    } catch (e) {
      error = (e as Error).message;
    }
    expect(error).toMatch(/permission denied/);
    env.record({
      q: 'Q03',
      question:
        'Can pos_app enqueue with EXECUTE on add_job/remove_job/complete_jobs only (S02 design §3 graphile_worker row)?',
      outcome: 'CONTRADICTED',
      observed: {
        error,
        reason:
          'graphile_worker.add_job is SECURITY INVOKER; it inserts into graphile_worker._private_* tables with the caller privileges.',
        remediation:
          'Q03b: kernel.enqueue_job SECURITY DEFINER wrapper (fixed search_path) granted to pos_app; no direct table grants.',
      },
    });
  });

  it('Q04 schema install/upgrade and worker grants: non-owner vs owner (RLS on private tables)', async () => {
    // (a) Grants only: Graphile enables RLS (no policies) on its private tables -> non-owners denied.
    let nonOwnerError = '';
    try {
      await env.sql("select graphile_worker.add_job('spk_noop', '{}'::json)", [], 'pos_kernel');
    } catch (e) {
      nonOwnerError = (e as Error).message;
    }
    expect(nonOwnerError).toMatch(/row-level security/);
    const rls = await env.sql<{
      relname: string;
      relrowsecurity: boolean;
      relforcerowsecurity: boolean;
    }>(
      "select c.relname, c.relrowsecurity, c.relforcerowsecurity from pg_class c join pg_namespace n on n.oid = c.relnamespace where n.nspname = 'graphile_worker' and c.relkind = 'r' order by 1",
    );
    // (b) Transfer ownership of the Graphile schema objects to pos_kernel (runner step as migrator
    //     needs membership in pos_kernel to do this outside a superuser session).
    await env.sql('GRANT pos_kernel TO pos_migrator');
    await env.sql(TRANSFER_OWNERSHIP_SQL, [], 'pos_migrator');
    await env.sql("select graphile_worker.add_job('spk_noop', '{}'::json)", [], 'pos_kernel');
    const ran: string[] = [];
    const runner = await startRunner({
      spk_noop: () => {
        ran.push('ok');
        return Promise.resolve();
      },
    });
    await waitFor(() => ran.length === 1, 10_000);
    await runner.stop();
    // (c) Upgrades: runMigrations through a migrator connection that SET ROLEs to pos_kernel.
    const migrator = env.pool('pos_migrator');
    migrator.on('connect', (client) => {
      void client.query('SET ROLE pos_kernel');
    });
    await runMigrations({ pgPool: migrator, logger: silentLogger });
    env.record({
      q: 'Q04',
      question:
        'Which role runs the worker / owns graphile_worker; grants for pos_kernel (S02 design §3 graphile_worker row)',
      outcome: 'CONTRADICTED',
      observed: {
        nonOwnerWithFullGrants: nonOwnerError,
        rlsOnPrivateTables: rls.map(
          (r) =>
            `${r.relname}: rls=${String(r.relrowsecurity)} force=${String(r.relforcerowsecurity)}`,
        ),
        workingModel:
          'graphile_worker schema + objects owned by pos_kernel (NOBYPASSRLS; owner bypasses non-forced RLS). Runner installs/upgrades as pos_migrator with SET ROLE pos_kernel (requires GRANT pos_kernel TO pos_migrator).',
        upgradeViaSetRole: 'runMigrations succeeded through SET ROLE pos_kernel',
        designImpact:
          'S02 design §3 row "graphile_worker.*" must change: owner pos_kernel, not pos_migrator; pos_app gets EXECUTE on a kernel SECURITY DEFINER wrapper only (Q03b).',
      },
    });
  });

  it('Q03b enqueue through a SECURITY DEFINER kernel wrapper is atomic with the caller transaction', async () => {
    await env.sql(
      `
      CREATE SCHEMA IF NOT EXISTS kernel;
      GRANT USAGE ON SCHEMA kernel TO pos_app;
      -- Created as pos_kernel (SET ROLE; the migrator does not inherit its privileges, so it cannot
      -- see graphile_worker itself). CREATE on kernel is granted only for the change.
      GRANT USAGE, CREATE ON SCHEMA kernel TO pos_kernel;
      SET ROLE pos_kernel;
      CREATE OR REPLACE FUNCTION kernel.enqueue_job(task text, payload json, run_at timestamptz DEFAULT NULL,
          job_key text DEFAULT NULL, job_key_mode text DEFAULT 'replace', max_attempts int DEFAULT NULL)
        RETURNS bigint LANGUAGE sql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
          SELECT (graphile_worker.add_job(task, payload, NULL, run_at, max_attempts, job_key, NULL, NULL, job_key_mode)).id
        $$;
      REVOKE ALL ON FUNCTION kernel.enqueue_job(text, json, timestamptz, text, text, int) FROM PUBLIC;
      GRANT EXECUTE ON FUNCTION kernel.enqueue_job(text, json, timestamptz, text, text, int) TO pos_app;
      RESET ROLE;
      REVOKE CREATE ON SCHEMA kernel FROM pos_kernel;
    `,
      [],
      'pos_migrator',
    );
    const app = env.pool('pos_app');
    const rollback = await app.connect();
    await rollback.query('BEGIN');
    await rollback.query('INSERT INTO public.spike_domain VALUES (1)');
    await rollback.query("SELECT kernel.enqueue_job('spk_atomic', json_build_object('n', 1))");
    await rollback.query('ROLLBACK');
    rollback.release();
    expect(await jobs("task_identifier = 'spk_atomic'")).toHaveLength(0);

    const commit = await app.connect();
    await commit.query('BEGIN');
    await commit.query('INSERT INTO public.spike_domain VALUES (2)');
    await commit.query("SELECT kernel.enqueue_job('spk_atomic', json_build_object('n', 2))");
    await commit.query('COMMIT');
    commit.release();
    expect(await jobs("task_identifier = 'spk_atomic'")).toHaveLength(1);

    const ran: number[] = [];
    const runner = await startRunner({
      spk_atomic: (payload) => {
        ran.push((payload as { n: number }).n);
        return Promise.resolve();
      },
    });
    await waitFor(() => ran.length === 1, 10_000);
    await runner.stop();
    let directInsert = '';
    try {
      await env.sql(
        "insert into graphile_worker._private_jobs (task_id, payload) values (1, '{}')",
        [],
        'pos_app',
      );
    } catch (e) {
      directInsert = (e as Error).message;
    }
    expect(directInsert).toMatch(/permission denied/);
    env.record({
      q: 'Q03b',
      question:
        'Is enqueue atomic with the caller transaction when called through a definer wrapper (S02-DR-085)?',
      outcome: 'CONFIRMED',
      observed: {
        wrapper:
          'kernel.enqueue_job(...) SECURITY DEFINER, owner pos_kernel, search_path pinned, EXECUTE revoked from PUBLIC and granted to pos_app',
        rolledBackJobs: 0,
        committedJobs: 1,
        executedPayloads: ran,
        directTableAccessForPosApp: directInsert,
      },
    });
  });

  it('Q01 delayed jobs do not run before run_at, start promptly after, and survive a runner restart', async () => {
    const started: { name: string; at: number }[] = [];
    const tasks = {
      spk_delayed: (payload: unknown) => {
        started.push({ name: (payload as { name: string }).name, at: Date.now() });
        return Promise.resolve();
      },
    };
    const first = await startRunner(tasks);
    const add = async (name: string, seconds: number): Promise<number> => {
      const [row] = await env.sql<{ run_at: Date }>(
        "select (graphile_worker.add_job('spk_delayed', json_build_object('name', $1::text), run_at => now() + ($2 || ' seconds')::interval)).run_at",
        [name, String(seconds)],
        'pos_kernel',
      );
      return row?.run_at.getTime() ?? 0;
    };
    const runAt = await add('a', 2);
    const runAtRestart = await add('b', 4);
    await sleep(1_000);
    expect(started).toHaveLength(0);
    await waitFor(() => started.length === 1, 10_000);
    // Restart: stop the runner before job b is due, start a new one after its run_at has passed.
    await first.stop();
    await sleep(Math.max(0, runAtRestart - Date.now() + 500));
    const second = await startRunner(tasks);
    await waitFor(() => started.length === 2, 10_000);
    await second.stop();
    const latenessMs = (started.find((x) => x.name === 'a')?.at ?? 0) - runAt;
    const restartedRan = started.some((x) => x.name === 'b');
    const restartedLateMs = (started.find((x) => x.name === 'b')?.at ?? 0) - runAtRestart;
    expect(latenessMs).toBeGreaterThanOrEqual(-50);
    expect(latenessMs).toBeLessThan(1_500);
    expect(restartedRan).toBe(true);
    env.record({
      q: 'Q01',
      question:
        'Delayed jobs (run_at) honor the schedule, pickup lateness at pollInterval 200 ms, survival across a runner restart',
      outcome: 'CONFIRMED',
      observed: {
        latenessMs,
        pollIntervalMs: 200,
        clock: 'database now() (useNodeTime=false)',
        survivedRestart: restartedRan,
        lateAfterRestartMs: restartedLateMs,
        note: 'Restart = runner.stop() then a new run() in the same process; a job overdue at startup runs on the first poll. Hosted container restart pending with S22.',
      },
    });
  });

  it('Q02 job_key modes: replace, preserve_run_at, unsafe_dedupe', async () => {
    const add = async (payload: object, runAtSeconds: number, mode: string): Promise<void> => {
      await env.sql(
        `select graphile_worker.add_job('spk_keyed', $1::json, run_at => now() + ($2 || ' seconds')::interval, job_key => 'K1', job_key_mode => $3)`,
        [JSON.stringify(payload), String(runAtSeconds), mode],
        'pos_kernel',
      );
    };
    await add({ v: 1 }, 600, 'replace');
    const first = (await jobs("key = 'K1'"))[0];
    await add({ v: 2 }, 300, 'replace');
    const replaced = await jobs("key = 'K1'");
    expect(replaced).toHaveLength(1);
    expect(replaced[0]?.payload).toEqual({ v: 2 });
    expect(replaced[0]?.run_at.getTime()).toBeLessThan(first?.run_at.getTime() ?? 0);
    await add({ v: 3 }, 900, 'preserve_run_at');
    const preserved = (await jobs("key = 'K1'"))[0];
    expect(preserved?.payload).toEqual({ v: 3 });
    expect(preserved?.run_at.getTime()).toBe(replaced[0]?.run_at.getTime());
    await add({ v: 4 }, 1, 'unsafe_dedupe');
    const deduped = await jobs("key = 'K1'");
    expect(deduped).toHaveLength(1);
    expect(deduped[0]?.payload).toEqual({ v: 3 });
    await env.sql("select graphile_worker.remove_job('K1')", [], 'pos_kernel');
    expect(await jobs("key = 'K1'")).toHaveLength(0);
    env.record({
      q: 'Q02',
      question:
        'job_key modes replace / preserve_run_at / unsafe_dedupe on an unlocked job; remove_job',
      outcome: 'CONFIRMED',
      observed: {
        replace: 'single row; payload and run_at replaced',
        preserve_run_at: 'payload replaced; run_at kept',
        unsafe_dedupe: 'existing job left untouched (payload not updated)',
        remove_job: 'deletes the unlocked keyed job',
      },
    });
  });

  it('Q02b replacing a job_key whose job is currently locked (running)', async () => {
    const seen: number[] = [];
    let release: (() => void) | undefined;
    const gate = new Promise<void>((r) => {
      release = r;
    });
    const runner = await startRunner(
      {
        spk_locked: async (payload) => {
          seen.push((payload as { v: number }).v);
          if ((payload as { v: number }).v === 1) await gate;
        },
      },
      { concurrency: 1 },
    );
    await env.sql(
      "select graphile_worker.add_job('spk_locked', '{\"v\":1}'::json, job_key => 'L1')",
      [],
      'pos_kernel',
    );
    await waitFor(() => seen.length === 1, 10_000);
    const lockedBefore = await jobs("task_identifier = 'spk_locked'");
    await env.sql(
      "select graphile_worker.add_job('spk_locked', '{\"v\":2}'::json, job_key => 'L1')",
      [],
      'pos_kernel',
    );
    const during = await jobs("task_identifier = 'spk_locked'");
    release?.();
    await waitFor(() => seen.includes(2), 10_000);
    await waitFor(async () => (await jobs("task_identifier = 'spk_locked'")).length === 0, 10_000);
    await runner.stop();
    expect(during).toHaveLength(2);
    const old = during.find((j) => j.payload['v'] === 1);
    const fresh = during.find((j) => j.payload['v'] === 2);
    expect(old?.locked_at).not.toBeNull();
    expect(old?.key).toBeNull();
    expect(fresh?.key).toBe('L1');
    env.record({
      q: 'Q02b',
      question: 'Replacing a locked keyed job (S02-DR-085 jobKey semantics)',
      outcome: 'CONFIRMED',
      observed: {
        lockedJobKeyBefore: lockedBefore[0]?.key,
        afterReplace:
          'running job keeps executing with key cleared (NULL); a NEW job is created with the key and new payload',
        bothExecuted: [...seen],
        consequence:
          'Handlers must be idempotent: a replace during execution yields a second run (expected by S02 idempotent wrappers).',
      },
    });
  });

  it('Q06 native retries: attempts, last_error and exp(least(attempts,10)) s backoff', async () => {
    const attemptsSeen: number[] = [];
    const runner = await startRunner({
      spk_flaky: (_p, helpers) => {
        attemptsSeen.push(helpers.job.attempts);
        return Promise.reject(new Error('spk_flaky failure'));
      },
    });
    await env.sql(
      "select graphile_worker.add_job('spk_flaky', '{}'::json, max_attempts => 3)",
      [],
      'pos_kernel',
    );
    const failed = await waitFor(
      async () =>
        (await jobs("task_identifier = 'spk_flaky' and attempts = 1 and locked_at is null"))[0],
      10_000,
    );
    const [now] = await env.sql<{ now: Date }>('select now()');
    await runner.stop();
    const delaySeconds = (failed.run_at.getTime() - (now?.now.getTime() ?? 0)) / 1000;
    expect(failed.last_error).toContain('spk_flaky failure');
    expect(delaySeconds).toBeGreaterThan(1.5);
    expect(delaySeconds).toBeLessThan(3.0);
    await env.sql(
      "select graphile_worker.permanently_fail_jobs(array(select id from graphile_worker.jobs where task_identifier = 'spk_flaky'), 'spike cleanup')",
      [],
      'pos_kernel',
    );
    env.record({
      q: 'Q06',
      question: 'Native retry/backoff shape and configurability (DD-S02-03)',
      outcome: 'CONFIRMED',
      observed: {
        attemptsSeen,
        firstRetryDelaySeconds: Number(delaySeconds.toFixed(2)),
        formula:
          'run_at = greatest(now(), run_at) + exp(least(attempts, 10)) seconds (hard-coded in failJobs SQL)',
        configurable: false,
        consequence:
          'Full-jitter logical retries must be implemented by the kernel (new physical job per attempt), as DD-S02-03 assumes.',
      },
    });
  });

  it('Q07 runner.stop() waits for in-flight jobs; completion durability when the pool closes right after stop()', async () => {
    // Each variant mimics a SIGTERM handler: await runner.stop(), then close the pool (startRunner does this).
    const variant = async (label: string, completeJobBatchDelay?: number) => {
      let completed = false;
      let aborted = false;
      const runner = await startRunner(
        {
          [`spk_slow_${label}`]: async (_p, helpers) => {
            helpers.abortSignal.addEventListener('abort', () => {
              aborted = true;
            });
            await sleep(2_000);
            completed = true;
          },
        },
        completeJobBatchDelay === undefined ? {} : { completeJobBatchDelay },
      );
      await env.sql(
        "select graphile_worker.add_job($1, '{}'::json)",
        [`spk_slow_${label}`],
        'pos_kernel',
      );
      await waitFor(
        async () =>
          (await jobs(`task_identifier = 'spk_slow_${label}' and locked_at is not null`)).length ===
          1,
        10_000,
      );
      const t0 = Date.now();
      await runner.stop();
      const stopMs = Date.now() - t0;
      await sleep(500);
      const left = await jobs(`task_identifier = 'spk_slow_${label}'`);
      return {
        completeJobBatchDelay: completeJobBatchDelay ?? -1,
        stopResolvedAfterMs: stopMs,
        inFlightJobCompleted: completed,
        abortSignalFired: aborted,
        jobRowLeftLocked: left.length === 1 && left[0]?.locked_at !== null,
      };
    };
    const byDefault = await variant('default');
    const batched = await variant('batched', 0);
    expect(byDefault.inFlightJobCompleted).toBe(true);
    expect(batched.inFlightJobCompleted).toBe(true);
    expect(batched.jobRowLeftLocked).toBe(false);
    env.record({
      q: 'Q07',
      question: 'runner.stop() semantics for SIGTERM handling (S02 design shutdown sequence)',
      outcome: byDefault.jobRowLeftLocked ? 'PARTIAL' : 'CONFIRMED',
      observed: {
        default: byDefault,
        completeJobBatchDelay0: batched,
        note: 'stop() stops fetching and waits for the running task function. With the default completeJobBatchDelay (-1) the completion UPDATE is not awaited (worker.js calls completeJob without await), so closing the pool or exiting right after stop() can lose it: the job stays locked and re-runs after recovery. With completeJobBatchDelay >= 0, gracefulShutdown awaits the batcher release, so the completion is flushed before stop() resolves.',
      },
    });
  });

  it('Q08 crash recovery: SIGKILLed worker leaves the job locked; force_unlock_workers releases it', async () => {
    await env.sql("select graphile_worker.add_job('spk_hang', '{}'::json)", [], 'pos_kernel');
    const child = spawn(
      process.execPath,
      [fileURLToPath(new URL('./crash-worker.mjs', import.meta.url)), env.url('pos_kernel')],
      { stdio: ['ignore', 'pipe', 'inherit'] },
    );
    await new Promise<void>((resolve, reject) => {
      child.stdout.on('data', (d: Buffer) => {
        if (d.toString().includes('LOCKED')) resolve();
      });
      child.on('exit', () => {
        reject(new Error('crash worker exited early'));
      });
    });
    child.removeAllListeners('exit');
    child.kill('SIGKILL');
    await new Promise((r) => child.once('exit', r));
    const locked = (await jobs("task_identifier = 'spk_hang'"))[0];
    expect(locked?.locked_by).not.toBeNull();
    // Sweeper rule (S02-DR-093): locked_by with no live session for that worker application_name.
    const liveCrash = await waitFor(async () => {
      const rows = await env.sql<{ n: string }>(
        "select count(*)::text as n from pg_stat_activity where application_name = 'pos-worker-crash'",
      );
      return rows[0]?.n === '0' ? 'gone' : undefined;
    }, 10_000);
    const t0 = Date.now();
    await env.sql(
      'select graphile_worker.force_unlock_workers($1::text[])',
      [[locked?.locked_by]],
      'pos_kernel',
    );
    const ran: number[] = [];
    const runner = await startRunner(
      {
        spk_hang: () => {
          ran.push(Date.now() - t0);
          return Promise.resolve();
        },
      },
      { appName: 'pos-worker-2' },
    );
    const [activity] = await env.sql<{ n: string }>(
      "select count(*)::text as n from pg_stat_activity where application_name = 'pos-worker-2'",
    );
    await waitFor(() => ran.length === 1, 10_000);
    await runner.stop();
    env.record({
      q: 'Q08',
      question:
        'Crash recovery: locked job after SIGKILL; detection via pg_stat_activity application_name; force_unlock_workers (S02-DR-093)',
      outcome: 'CONFIRMED',
      observed: {
        lockedByAfterKill: locked?.locked_by === null ? null : 'worker-<id> (present)',
        crashedSessionGoneFromPgStatActivity: liveCrash,
        applicationNameVisibleSessions: Number(activity?.n ?? 0),
        rerunAfterUnlockMs: ran[0],
        builtInStaleLockReset:
          '4 hours (hard-coded interval in resetLockedAt SQL) — far above the 2-minute target, so the kernel sweeper is required (RK-S02-06)',
      },
    });
  });

  it('Q09 add_jobs batch enqueue', async () => {
    await env.sql(
      `select graphile_worker.add_jobs(array[
      ('spk_batch', '{"i":1}'::json, null, null, null, null, null, null)::graphile_worker.job_spec,
      ('spk_batch', '{"i":2}'::json, null, null, null, null, null, null)::graphile_worker.job_spec
    ])`,
      [],
      'pos_kernel',
    );
    const batch = await jobs("task_identifier = 'spk_batch'");
    expect(batch).toHaveLength(2);
    const [attrs] = await env.sql<{ attrs: string }>(
      "select string_agg(attname, ',' order by attnum) as attrs from pg_attribute where attrelid = 'graphile_worker.job_spec'::regclass and attnum > 0",
    );
    await env.sql(
      "delete from graphile_worker._private_jobs where task_id = (select id from graphile_worker._private_tasks where identifier = 'spk_batch')",
      [],
      'pos_kernel',
    );
    env.record({
      q: 'Q09',
      question:
        'Is graphile_worker.add_jobs available for the outbox publisher batch path (S02 design publisher row)?',
      outcome: 'CONFIRMED',
      observed: { inserted: batch.length, jobSpecFields: attrs?.attrs },
    });
  });

  it('Q11 throughput of trivial jobs with 1, 2 and 4 runners (concurrency 10 each)', async () => {
    const N = 4_000;
    const results: { runners: number; jobsPerSecond: number; seconds: number }[] = [];
    for (const count of [1, 2, 4]) {
      await env.sql(
        `select graphile_worker.add_jobs(array(select ('spk_tp', json_build_object('i', g), null, null, null, null, null, null)::graphile_worker.job_spec from generate_series(1, ${String(N)}) g))`,
        [],
        'pos_kernel',
      );
      let done = 0;
      const t0 = Date.now();
      const started = await Promise.all(
        Array.from({ length: count }, (_, i) =>
          startRunner(
            {
              spk_tp: () => {
                done++;
                return Promise.resolve();
              },
            },
            { concurrency: 10, appName: `pos-worker-tp-${String(i)}` },
          ),
        ),
      );
      await waitFor(() => done >= N, 120_000, 50);
      const seconds = (Date.now() - t0) / 1000;
      await Promise.all(started.map((r) => r.stop()));
      expect(done).toBe(N);
      results.push({
        runners: count,
        seconds: Number(seconds.toFixed(2)),
        jobsPerSecond: Math.round(N / seconds),
      });
    }
    env.record({
      q: 'Q11',
      question: 'Throughput (trivial jobs/s) with 1, 2 and 4 runners on local Docker PostgreSQL 16',
      outcome: 'PARTIAL',
      observed: {
        jobsPerRound: N,
        concurrencyPerRunner: 10,
        results,
        note: 'Engineering baseline on a laptop (Colima Docker, runners in one Node process). Not representative of the reference hosting; repeat with S22 (S22-DR-062).',
      },
    });
  });

  it('Q12 per-run named queues at 1,000 active runs serialize per queue', async () => {
    const RUNS = 1_000;
    await env.sql(
      `select graphile_worker.add_jobs(array(
      select ('spk_q', json_build_object('run', r, 'seq', s), 'rt:' || r, null, null, null, null, null)::graphile_worker.job_spec
      from generate_series(1, ${String(RUNS)}) r, generate_series(1, 2) s order by s, r))`,
      [],
      'pos_kernel',
    );
    const active = new Map<number, number>();
    let maxPerQueue = 0;
    let done = 0;
    const order = new Map<number, number[]>();
    const t0 = Date.now();
    const runner = await startRunner(
      {
        spk_q: async (payload) => {
          const { run: r, seq } = payload as { run: number; seq: number };
          const n = (active.get(r) ?? 0) + 1;
          active.set(r, n);
          maxPerQueue = Math.max(maxPerQueue, n);
          order.set(r, [...(order.get(r) ?? []), seq]);
          await sleep(2);
          active.set(r, (active.get(r) ?? 1) - 1);
          done++;
        },
      },
      { concurrency: 10 },
    );
    await waitFor(() => done >= RUNS * 2, 180_000, 100);
    const seconds = (Date.now() - t0) / 1000;
    await runner.stop();
    const inOrder = [...order.values()].every((seqs) => seqs.join(',') === '1,2');
    const [queues] = await env.sql<{ n: string }>(
      'select count(*)::text as n from graphile_worker._private_job_queues',
    );
    const utilsPool = env.pool('pos_kernel', 'pos-worker-cleanup');
    const utils = await makeWorkerUtils({ pgPool: utilsPool, logger: silentLogger });
    await utils.cleanup({ tasks: ['GC_JOB_QUEUES'] });
    await utils.release();
    await env.releasePool(utilsPool);
    const [afterGc] = await env.sql<{ n: string }>(
      'select count(*)::text as n from graphile_worker._private_job_queues',
    );
    expect(maxPerQueue).toBe(1);
    expect(Number(afterGc?.n ?? -1)).toBe(0);
    expect(inOrder).toBe(true);
    env.record({
      q: 'Q12',
      question:
        'Per-run named queues (queue_name rt:<runId>) at 1,000 active runs (S10 OQ-3, R10-4)',
      outcome: 'CONFIRMED',
      observed: {
        runs: RUNS,
        jobsPerRun: 2,
        maxConcurrentPerQueue: maxPerQueue,
        fifoWithinQueue: inOrder,
        seconds: Number(seconds.toFixed(2)),
        jobsPerSecond: Math.round((RUNS * 2) / seconds),
        queueRowsAfterDrain: Number(queues?.n ?? 0),
        queueRowsAfterGcJobQueues: Number(afterGc?.n ?? -1),
        note: 'Named queues serialize per run without advisory locks. _private_job_queues rows are NOT deleted when a queue drains (one row per run remains); WorkerUtils.cleanup({ tasks: [GC_JOB_QUEUES] }) removes them, so the kernel needs a periodic cleanup cron.',
      },
    });
  });

  it('Q05 crontab executes each tick once across two worker instances', async () => {
    const ticks: { worker: string; ts: string }[] = [];
    const task =
      (name: string): Task =>
      (payload) => {
        ticks.push({ worker: name, ts: (payload as { _cron: { ts: string } })._cron.ts });
        return Promise.resolve();
      };
    const a = await startRunner(
      { spk_cron: task('A') },
      { appName: 'pos-worker-cron-a', crontab: '* * * * * spk_cron' },
    );
    const b = await startRunner(
      { spk_cron: task('B') },
      { appName: 'pos-worker-cron-b', crontab: '* * * * * spk_cron' },
    );
    await waitFor(() => ticks.length >= 1, 70_000, 250);
    await sleep(3_000);
    await a.stop();
    await b.stop();
    const perTick = new Map<string, number>();
    for (const t of ticks) perTick.set(t.ts, (perTick.get(t.ts) ?? 0) + 1);
    expect([...perTick.values()].every((n) => n === 1)).toBe(true);
    const known = await env.sql<{ identifier: string }>(
      'select identifier from graphile_worker._private_known_crontabs',
    );
    env.record({
      q: 'Q05',
      question: 'Cron uniqueness per tick across 2 instances (S02-DR-090)',
      outcome: 'CONFIRMED',
      observed: {
        ticks,
        executionsPerTick: Object.fromEntries(perTick),
        knownCrontabs: known.map((k) => k.identifier),
      },
    });
  });
});
