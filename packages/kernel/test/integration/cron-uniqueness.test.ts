import { performance } from 'node:perf_hooks';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { z } from 'zod';
import { CronRegistry, defineCron } from '../../src/jobs/cron.js';
import type { CronTick } from '../../src/jobs/cron.js';
import { TaskRegistry, defineTask } from '../../src/jobs/define-task.js';
import type { CronHooks, CronOffer, CronSkip } from '../../src/jobs/runner.js';
import { createTestDatabase } from '../../src/testing/db.js';
import type { TestDatabase } from '../../src/testing/db.js';
import { ids, poolsConfig, startRunner } from './fixtures/jobs.js';
import type { JobHarness } from './fixtures/jobs.js';

/** T02-036: cron items run once per tick across instances (S02-DR-090). */
let tdb: TestDatabase;
const MINUTE_MS = 60_000;
const runs: string[] = [];

const tasks = new TaskRegistry()
  .register(
    defineTask({
      key: 'cron.tick',
      payload: z.strictObject({ source: z.literal('cron') }),
      scope: 'PLATFORM',
      handler: (ctx) => {
        runs.push(ctx.jobKey);
        return Promise.resolve();
      },
    }),
  )
  .seal();

const crons = new CronRegistry()
  .register(
    defineCron({
      key: 'test.every-minute',
      schedule: '* * * * *',
      task: 'cron.tick',
      payload: { source: 'cron' },
    }),
  )
  .seal();

/**
 * Wall time for Graphile's cron loop, which reads `Date`: shifted ahead so five minutes of ticks
 * pass in seconds. Only ever moves forward, as a real clock would.
 */
const RealDate = Date;
let offsetMs = 0;
class ShiftedDate extends RealDate {
  constructor(...args: unknown[]) {
    if (args.length === 0) super(RealDate.now() + offsetMs);
    else super(...(args as [string]));
  }

  static override now(): number {
    return RealDate.now() + offsetMs;
  }

  static override [Symbol.hasInstance](value: unknown): boolean {
    return value instanceof RealDate;
  }
}
const shiftTo = (ms: number) => {
  offsetMs = Math.max(offsetMs, ms - RealDate.now());
};

/** Polls on the monotonic clock: shifted wall time would end a `Date`-based wait at once. */
async function until(check: () => boolean, timeoutMs: number, what: string): Promise<void> {
  const deadline = performance.now() + timeoutMs;
  while (!check()) {
    if (performance.now() > deadline) throw new Error(`timed out waiting for ${what}`);
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
}

const harnesses: JobHarness[] = [];
const start = async (instance: string, hooks: CronHooks) => {
  const jobs = await startRunner(tdb.postgres, tdb.db, tasks, {
    crons,
    ids,
    cronHooks: hooks,
    pools: poolsConfig(tdb.postgres, { POS_INSTANCE_ID: instance }),
  });
  harnesses.push(jobs);
  return jobs;
};

beforeAll(async () => {
  tdb = await createTestDatabase();
});

afterAll(async () => {
  await tdb.stop();
});

beforeEach(() => {
  runs.length = 0;
});

afterEach(async () => {
  await Promise.all(harnesses.splice(0).map((jobs) => jobs.runner.stop()));
  globalThis.Date = RealDate;
  offsetMs = 0;
});

describe('cron items across instances (S02-DR-090)', () => {
  it('runs each of five ticks exactly once with two instances offering every tick', async () => {
    globalThis.Date = ShiftedDate as DateConstructor;
    const offers: { readonly instance: string; readonly at: number }[] = [];
    const ticks: CronTick[] = [];
    const ticked = 5;
    let lastShifted = 0;
    let shifts = 0;
    const hooks = (instance: string): CronHooks => ({
      onOffered: (offer: CronOffer) => {
        const at = RealDate.parse(offer.scheduledFor);
        offers.push({ instance, at });
        // Once per tick, jump to just before the next one; Graphile then waits ~300 ms for it.
        if (at > lastShifted && shifts < ticked - 1) {
          lastShifted = at;
          shifts += 1;
          shiftTo(at + MINUTE_MS - 300);
        }
      },
      onTick: (tick) => ticks.push(tick),
    });

    // Both instances start 2 s before a minute and are waiting for it together.
    const now = RealDate.now();
    shiftTo(now - (now % MINUTE_MS) + MINUTE_MS - 2_000);
    await Promise.all([start('cron-a', hooks('cron-a')), start('cron-b', hooks('cron-b'))]);

    await until(() => runs.length >= ticked, 30_000, `${String(ticked)} ticks`);
    // A duplicate would run within the poll interval.
    await new Promise((resolve) => setTimeout(resolve, 1_500));

    expect(runs).toHaveLength(ticked);
    expect(new Set(runs).size).toBe(ticked);
    const scheduled = ticks.map((tick) => RealDate.parse(tick.scheduledFor)).sort((a, b) => a - b);
    // Consecutive whole minutes.
    const first = scheduled[0] ?? Number.NaN;
    expect(first % MINUTE_MS).toBe(0);
    expect(scheduled).toEqual(scheduled.map((_, i) => first + i * MINUTE_MS));
    expect(ticks.map((tick) => tick.jobKey).sort()).toEqual([...runs].sort());
    for (const tick of ticks) {
      expect(tick).toMatchObject({
        key: 'test.every-minute',
        task: 'cron.tick',
        backfilled: false,
      });
      expect(tick.jobKey).toBe(`cron:test.every-minute:${tick.scheduledFor}`);
    }
    // Every tick after the first was offered by both instances; one offer added its job.
    for (const at of scheduled.slice(1)) {
      const by = offers.filter((offer) => offer.at === at).map((offer) => offer.instance);
      expect(new Set(by)).toEqual(new Set(['cron-a', 'cron-b']));
    }
    const [{ last } = { last: null }] = await tdb.postgres.sql<{ last: Date | null }>(
      `SELECT last_execution AS last FROM graphile_worker._private_known_crontabs
        WHERE identifier = 'test.every-minute'`,
      [],
      'pos_kernel',
    );
    expect(last?.getTime()).toBe(scheduled.at(-1));
  });

  it('skips and reports ticks missed while no worker ran (backfill 0)', async () => {
    const now = Date.now();
    const lastRun = now - (now % MINUTE_MS) - 10 * MINUTE_MS;
    await tdb.postgres.sql(
      `UPDATE graphile_worker._private_known_crontabs SET last_execution = $1
        WHERE identifier = 'test.every-minute'`,
      [new Date(lastRun)],
      'pos_kernel',
    );
    const skips: CronSkip[] = [];
    const startedAt = Date.now();
    await start('cron-c', { onSkipped: (skip) => skips.push(skip) });

    expect(skips).toHaveLength(1);
    expect(skips[0]).toMatchObject({
      key: 'test.every-minute',
      task: 'cron.tick',
      since: new Date(lastRun).toISOString(),
    });
    // Minutes after the last run up to the start, less the 5 s grace.
    const due = Math.floor((startedAt - 5_000 - lastRun - 1) / MINUTE_MS);
    expect(skips[0]?.missed).toBeGreaterThanOrEqual(due);
    expect(skips[0]?.missed).toBeLessThanOrEqual(due + 1);
    // Nothing was backfilled.
    await new Promise((resolve) => setTimeout(resolve, 1_500));
    expect(
      runs.filter((key) => Date.parse(key.split(':').slice(2).join(':')) < startedAt - MINUTE_MS),
    ).toEqual([]);
  });
});
