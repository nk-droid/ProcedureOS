import pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { z } from 'zod';
import { withKernelTx } from '../../src/db/tx.js';
import { TaskRegistry, defineTask } from '../../src/jobs/define-task.js';
import { DEFAULT_STALE_LOCK_MS, WorkerSweeper } from '../../src/jobs/sweeper.js';
import { createTestDatabase } from '../../src/testing/db.js';
import type { TestDatabase } from '../../src/testing/db.js';
import { clock, ids, startRunner, waitFor } from './fixtures/jobs.js';
import type { JobHarness } from './fixtures/jobs.js';

/** T02-037: the crash-recovery sweeper (S02-DR-093, NFR-REL-001). */
let tdb: TestDatabase;
let jobs: JobHarness;
const Payload = z.strictObject({ label: z.string() });
const gates = new Map<string, () => void>();
const runs: string[] = [];

const tasks = new TaskRegistry()
  .register(
    defineTask({
      key: 'sweep.hold',
      payload: Payload,
      scope: 'PLATFORM',
      timeoutMs: 120_000,
      handler: (ctx, p) => {
        runs.push(p.label);
        return new Promise<void>((resolve) => {
          gates.set(p.label, resolve);
          ctx.signal.addEventListener('abort', () => {
            resolve();
          });
        });
      },
    }),
  )
  .seal();

type JobRow = {
  key: string | null;
  locked_by: string | null;
  attempts: number;
  queue_locked_by: string | null;
};

const job = async (id: string) => {
  const [row] = await tdb.postgres.sql<JobRow>(
    `SELECT j.key, j.locked_by, j.attempts, q.locked_by AS queue_locked_by
       FROM graphile_worker._private_jobs j
       LEFT JOIN graphile_worker._private_job_queues q ON q.id = j.job_queue_id
      WHERE j.id = $1`,
    [id],
    'pos_kernel',
  );
  return row;
};

/**
 * A job of a task no runner here knows, locked by `lockedBy` `ageMs` ago, as a crashed worker
 * leaves it; with `queue`, its named queue is locked too.
 */
async function lockedJob(lockedBy: string, ageMs: number, queue?: string): Promise<string> {
  const [added] = await tdb.postgres.sql<{ id: string }>(
    `SELECT id::text FROM graphile_worker.add_job('sweep.orphan', '{}'::json, queue_name => $1)`,
    [queue ?? null],
    'pos_kernel',
  );
  const id = added?.id ?? '';
  const lockedAt = new Date(Date.now() - ageMs);
  await tdb.postgres.sql(
    `UPDATE graphile_worker._private_jobs SET locked_by = $2, locked_at = $3, attempts = 1
      WHERE id = $1`,
    [id, lockedBy, lockedAt],
    'pos_kernel',
  );
  if (queue !== undefined) {
    await tdb.postgres.sql(
      `UPDATE graphile_worker._private_job_queues SET locked_by = $2, locked_at = $3
        WHERE queue_name = $1`,
      [queue, lockedBy, lockedAt],
      'pos_kernel',
    );
  }
  return id;
}

beforeAll(async () => {
  tdb = await createTestDatabase();
  jobs = await startRunner(tdb.postgres, tdb.db, tasks, { ids });
});

afterAll(async () => {
  for (const release of gates.values()) release();
  await jobs.runner.stop();
  await tdb.stop();
});

describe('what pos_kernel sees in pg_stat_activity', () => {
  it('sees the database and application name of every session, not their activity', async () => {
    const app = new pg.Client({
      connectionString: tdb.postgres.url('pos_app'),
      application_name: 'probe-app',
    });
    const peer = new pg.Client({
      connectionString: tdb.postgres.url('pos_kernel'),
      application_name: 'probe-kernel',
    });
    await app.connect();
    await peer.connect();
    try {
      await app.query('SELECT 1');
      const rows = await tdb.postgres.sql<{
        application_name: string;
        same_db: boolean;
        usename: string | null;
        state: string | null;
        query: string | null;
      }>(
        `SELECT application_name, datname = current_database() AS same_db, usename::text, state,
                query
           FROM pg_catalog.pg_stat_activity
          WHERE application_name IN ('probe-app', 'probe-kernel')
          ORDER BY application_name`,
        [],
        'pos_kernel',
      );
      expect(rows).toEqual([
        {
          application_name: 'probe-app',
          same_db: true,
          usename: 'pos_app',
          state: null,
          query: '<insufficient privilege>',
        },
        {
          application_name: 'probe-kernel',
          same_db: true,
          usename: 'pos_kernel',
          state: 'idle',
          query: expect.any(String) as unknown,
        },
      ]);
    } finally {
      await app.end();
      await peer.end();
    }
  });

  it('cannot terminate another role’s session (the sweeper never tries)', async () => {
    const app = new pg.Client({
      connectionString: tdb.postgres.url('pos_app'),
      application_name: 'probe-terminate',
    });
    await app.connect();
    try {
      await expect(
        tdb.postgres.sql(
          `SELECT pg_terminate_backend(pid) FROM pg_catalog.pg_stat_activity
            WHERE application_name = 'probe-terminate'`,
          [],
          'pos_kernel',
        ),
      ).rejects.toThrow(/permission denied|must be a member/i);
    } finally {
      await app.end();
    }
  });
});

describe('WorkerSweeper (S02-DR-093)', () => {
  const sweeper = () => new WorkerSweeper({ db: tdb.db, clock });

  it('locks a running job by the runner ID, which is its sessions’ application name', async () => {
    const id = jobs.runner.id ?? '';
    expect(id).toMatch(/^pos-worker-jobs-test-[0-9a-f]{12}$/);
    const sessions = await tdb.postgres.sql<{ n: number }>(
      `SELECT count(*)::int AS n FROM pg_catalog.pg_stat_activity
        WHERE datname = current_database() AND application_name = $1`,
      [id],
      'pos_kernel',
    );
    expect(sessions[0]?.n).toBeGreaterThan(0);

    await withKernelTx(tdb.db, (tx) =>
      jobs.scheduler.schedule(
        tx,
        { task: 'sweep.hold', payload: { label: 'live' }, jobKey: 'live-1' },
        { correlationId: ids.next('cor') },
      ),
    );
    await waitFor(() => (gates.has('live') ? true : undefined), 10_000, 'the live job');
    const [running] = await tdb.postgres.sql<{ id: string; locked_by: string }>(
      `SELECT j.id::text, j.locked_by FROM graphile_worker._private_jobs j
         JOIN graphile_worker._private_tasks t ON t.id = j.task_id
        WHERE t.identifier = 'sweep.hold' AND j.locked_by IS NOT NULL`,
      [],
      'pos_kernel',
    );
    expect(running?.locked_by).toBe(id);

    // Even a lock far older than the threshold is kept while its runner has sessions.
    await tdb.postgres.sql(
      `UPDATE graphile_worker._private_jobs SET locked_at = now() - interval '1 hour' WHERE id = $1`,
      [running?.id],
      'pos_kernel',
    );
    expect(await sweeper().sweep()).toEqual({ runnerIds: [], recoveredJobs: 0 });
    expect((await job(running?.id ?? ''))?.locked_by).toBe(id);

    gates.get('live')?.();
    await waitFor(async () => ((await job(running?.id ?? '')) === undefined ? true : undefined));
  });

  it('releases a dead runner’s locks older than 60 s, its named queue included', async () => {
    const dead = 'pos-worker-gone-0123456789ab';
    const queued = await lockedJob(dead, DEFAULT_STALE_LOCK_MS + 30_000, 'orphans');
    const plain = await lockedJob(dead, 5 * 60_000);

    const result = await sweeper().sweep();
    expect(result).toEqual({ runnerIds: [dead], recoveredJobs: 2 });
    for (const id of [queued, plain]) {
      // Released for a retry: unlocked, with the crashed attempt counted.
      expect(await job(id)).toMatchObject({ locked_by: null, attempts: 1 });
    }
    expect((await job(queued))?.queue_locked_by).toBeNull();
    expect(await sweeper().sweep()).toEqual({ runnerIds: [], recoveredJobs: 0 });
  });

  it('keeps recent locks and locks it did not take', async () => {
    const recent = await lockedJob('pos-worker-young-0123456789ab', 10_000);
    const foreign = await lockedJob('graphile-pool-0123', 10 * 60_000);

    expect(await sweeper().sweep()).toEqual({ runnerIds: [], recoveredJobs: 0 });
    expect((await job(recent))?.locked_by).toBe('pos-worker-young-0123456789ab');
    expect((await job(foreign))?.locked_by).toBe('graphile-pool-0123');

    // Past the threshold, the young runner's lock goes too; the foreign one never does.
    const later = new WorkerSweeper({ db: tdb.db, clock, staleAfterMs: 5_000 });
    expect(await later.sweep()).toEqual({
      runnerIds: ['pos-worker-young-0123456789ab'],
      recoveredJobs: 1,
    });
    expect((await job(foreign))?.locked_by).toBe('graphile-pool-0123');
  });

  it('is a no-op on a database without workers or locks', async () => {
    const empty = await createTestDatabase();
    try {
      const result = await new WorkerSweeper({ db: empty.db, clock }).sweep();
      expect(result).toEqual({ runnerIds: [], recoveredJobs: 0 });
    } finally {
      await empty.stop();
    }
  });

  it('rejects a negative threshold', () => {
    expect(() => new WorkerSweeper({ db: tdb.db, clock, staleAfterMs: -1 })).toThrow(
      /non-negative/,
    );
  });
});
