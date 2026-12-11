import { performance } from 'node:perf_hooks';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { WorkerSweeper } from '../../src/jobs/sweeper.js';
import { SystemClock } from '../../src/clock/system-clock.js';
import { createTestDatabase } from '../../src/testing/db.js';
import type { TestDatabase } from '../../src/testing/db.js';
import { holdJobs, readiness, scheduleHold, startWorker } from './fixtures/child.js';
import type { WorkerProcess } from './fixtures/child.js';

/** T02-037: the worker's SIGTERM sequence in a real process (S02-DR-092, S02-AC-029). */
let tdb: TestDatabase;
const workers: WorkerProcess[] = [];

const spawnWorker = async (graceMs: number) => {
  const started = await startWorker(tdb, { instance: 'shutdown', graceMs });
  workers.push(started.worker);
  return started;
};

beforeAll(async () => {
  tdb = await createTestDatabase();
});

afterAll(async () => {
  await tdb.stop();
});

beforeEach(async () => {
  await tdb.postgres.sql('DELETE FROM graphile_worker._private_jobs', [], 'pos_kernel');
});

afterEach(async () => {
  await Promise.all(workers.splice(0).map((worker) => worker.stop()));
});

describe('worker shutdown (S02-DR-092)', () => {
  it('on SIGTERM mid-job turns readiness false at once, lets the job finish and exits 0', async () => {
    const { worker, readyUrl } = await spawnWorker(10_000);
    expect(await readiness(readyUrl)).toBe(200);
    await scheduleHold(tdb, 'finishes', 1_500);
    await worker.next('job.started', { label: 'finishes' });

    const signalled = performance.now();
    worker.kill('SIGTERM');
    let status = await readiness(readyUrl);
    while (status === 200 && performance.now() - signalled < 1_000) {
      status = await readiness(readyUrl);
    }
    const notReadyAfterMs = performance.now() - signalled;
    expect(status).toBe(503);
    expect(notReadyAfterMs).toBeLessThan(500);
    // Readiness failed while the job was still running.
    expect(worker.has('job.finished', { label: 'finishes' })).toBe(false);

    const exit = await worker.exited;
    const exitedAfterMs = performance.now() - signalled;
    expect(exit).toEqual({ code: 0, signal: null });
    expect(exitedAfterMs).toBeLessThan(10_000);
    expect(worker.has('job.finished', { label: 'finishes' })).toBe(true);
    expect(worker.has('job.attempt', { jobKey: 'finishes', outcome: 'SUCCEEDED' })).toBe(true);
    expect(worker.has('shutdown.completed', { exitCode: 0 })).toBe(true);
    expect(await holdJobs(tdb)).toEqual([]);
  });

  it('aborts a job that outlasts the grace, releases it for a retry and still exits 0', async () => {
    const graceMs = 1_500;
    const { worker } = await spawnWorker(graceMs);
    await scheduleHold(tdb, 'outlasts', 60_000);
    await worker.next('job.started', { label: 'outlasts' });

    const signalled = performance.now();
    worker.kill('SIGTERM');
    const exit = await worker.exited;
    const exitedAfterMs = performance.now() - signalled;
    expect(exit).toEqual({ code: 0, signal: null });
    expect(exitedAfterMs).toBeGreaterThanOrEqual(graceMs);
    expect(exitedAfterMs).toBeLessThan(graceMs + 3_000);
    expect(worker.has('job.aborted', { label: 'outlasts' })).toBe(true);
    expect(worker.has('job.attempt', { jobKey: 'outlasts', outcome: 'PHYSICAL_RETRY' })).toBe(true);

    // Released before the pool closed: unlocked, the attempt counted, retried by the next worker.
    const [job] = await holdJobs(tdb);
    expect(job).toMatchObject({ locked_by: null, attempts: 1 });
    expect(job?.last_error).toMatch(/shutdown/i);
  });

  it('exits 1 at once on a second signal; the sweeper recovers what it held', async () => {
    const { worker, runnerId } = await spawnWorker(30_000);
    await scheduleHold(tdb, 'forced', 60_000);
    await worker.next('job.started', { label: 'forced' });

    worker.kill('SIGTERM');
    await worker.next('shutdown.started');
    const signalled = performance.now();
    worker.kill('SIGINT');
    const exit = await worker.exited;
    expect(exit).toEqual({ code: 1, signal: null });
    expect(performance.now() - signalled).toBeLessThan(1_000);
    expect(worker.has('shutdown.forced', { signal: 'SIGINT' })).toBe(true);

    const [held] = await holdJobs(tdb);
    expect(held?.locked_by).toBe(runnerId);
    const sweeper = new WorkerSweeper({ db: tdb.db, clock: new SystemClock(), staleAfterMs: 0 });
    expect(await sweeper.sweep()).toEqual({ runnerIds: [runnerId], recoveredJobs: 1 });
    expect((await holdJobs(tdb))[0]?.locked_by).toBeNull();
  });
});
