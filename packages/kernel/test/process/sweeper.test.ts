import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { createTestDatabase } from '../../src/testing/db.js';
import type { TestDatabase } from '../../src/testing/db.js';
import { holdJobs, scheduleHold, startWorker } from './fixtures/child.js';
import type { WorkerProcess } from './fixtures/child.js';

/**
 * T02-037: a worker killed mid-job loses nothing (S02-DR-093, NFR-REL-001). Real time throughout:
 * another worker's `kernel.workers.sweep` cron (every minute, 60 s stale-lock threshold) releases
 * the dead worker's job and runs it again, within 2 minutes of the crash.
 */
let tdb: TestDatabase;
const workers: WorkerProcess[] = [];
const RECOVERY_BOUND_MS = 120_000;

beforeAll(async () => {
  tdb = await createTestDatabase();
});

afterAll(async () => {
  await tdb.stop();
});

afterEach(async () => {
  await Promise.all(workers.splice(0).map((worker) => worker.stop()));
});

const sessionsOf = async (runnerId: string) =>
  (
    await tdb.postgres.sql<{ n: number }>(
      `SELECT count(*)::int AS n FROM pg_catalog.pg_stat_activity
        WHERE datname = current_database() AND application_name = $1`,
      [runnerId],
      'pos_kernel',
    )
  )[0]?.n;

describe('crash recovery (S02-DR-093)', () => {
  it('re-runs a SIGKILLed worker’s job on another worker within 2 minutes', async () => {
    const crashed = await startWorker(tdb, { instance: 'crashes', graceMs: 5_000 });
    workers.push(crashed.worker);
    await scheduleHold(tdb, 'survives', 3_000);
    const started = await crashed.worker.next('job.started', { label: 'survives' });
    const lockedAt = Number(started['at']);

    crashed.worker.kill('SIGKILL');
    expect(await crashed.worker.exited).toEqual({ code: null, signal: 'SIGKILL' });
    const [orphan] = await holdJobs(tdb);
    expect(orphan).toMatchObject({ locked_by: crashed.runnerId, attempts: 1 });
    // The dead runner's sessions are gone; that is what the sweeper looks for.
    await expect.poll(() => sessionsOf(crashed.runnerId), { timeout: 5_000 }).toBe(0);

    const survivor = await startWorker(tdb, {
      instance: 'survives',
      graceMs: 5_000,
      maintenance: true,
    });
    workers.push(survivor.worker);
    expect(survivor.runnerId).not.toBe(crashed.runnerId);

    const sweep = await survivor.worker.next(
      'sweep',
      { recoveredJobs: 1 },
      RECOVERY_BOUND_MS + 15_000,
    );
    expect(sweep['runnerIds']).toEqual([crashed.runnerId]);
    const rerun = await survivor.worker.next('job.started', { label: 'survives' });
    const recoveredAfterMs = Number(rerun['at']) - lockedAt;
    // Never before the 60 s threshold, always within the next sweep after it.
    expect(recoveredAfterMs).toBeGreaterThanOrEqual(60_000);
    expect(recoveredAfterMs).toBeLessThanOrEqual(RECOVERY_BOUND_MS);
    await survivor.worker.next('job.attempt', { jobKey: 'survives', outcome: 'SUCCEEDED' });
    expect(await holdJobs(tdb)).toEqual([]);

    survivor.worker.kill('SIGTERM');
    expect(await survivor.worker.exited).toEqual({ code: 0, signal: null });
  });
});
