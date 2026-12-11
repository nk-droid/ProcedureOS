import { describe, expect, it } from 'vitest';
import { intBetween, seededRandom } from '../../test/support/prng.js';
import { backoffCeiling, fullJitterDelay } from './backoff.js';
import type { BackoffOptions } from './backoff.js';

/** Seeded property runs: same cases every run, many shapes of input. */
const RUNS = 20_000;

type Case = {
  readonly attempt: number;
  readonly unit: number;
  readonly retryAfterMs: number | undefined;
  readonly options: BackoffOptions;
};

function cases(seed: number): Case[] {
  const random = seededRandom(seed);
  return Array.from({ length: RUNS }, () => {
    const baseMs = intBetween(random, 1, 1_000);
    return {
      attempt: intBetween(random, 0, 80),
      unit: random(),
      retryAfterMs: random() < 0.5 ? undefined : intBetween(random, 0, 60_000),
      options: { baseMs, capMs: intBetween(random, baseMs, 60_000) },
    };
  });
}

const violations = <T>(items: readonly T[], holds: (item: T) => boolean): T[] =>
  items.filter((item) => !holds(item)).slice(0, 3);

describe('fullJitterDelay properties', () => {
  const sample = cases(0x5eed);
  const delayOf = (c: Case): number =>
    fullJitterDelay(c.attempt, () => c.unit, c.options, c.retryAfterMs);

  it('is a non-negative integer', () => {
    expect(violations(sample, (c) => Number.isInteger(delayOf(c)) && delayOf(c) >= 0)).toEqual([]);
  });

  it('stays below the attempt ceiling without Retry-After', () => {
    const noHint = sample.map((c) => ({ ...c, retryAfterMs: undefined }));
    expect(
      violations(noHint, (c) => {
        const ceiling = backoffCeiling(c.attempt, c.options);
        return delayOf(c) < Math.max(ceiling, 1) && ceiling <= c.options.capMs;
      }),
    ).toEqual([]);
  });

  it('never undercuts Retry-After and never exceeds max(Retry-After, ceiling)', () => {
    expect(
      violations(sample, (c) => {
        const delay = delayOf(c);
        const floor = c.retryAfterMs ?? 0;
        return delay >= floor && delay <= Math.max(floor, backoffCeiling(c.attempt, c.options));
      }),
    ).toEqual([]);
  });

  it('grows with the random draw (full jitter is a uniform scale of the ceiling)', () => {
    expect(
      violations(sample, (c) => {
        const higher = { ...c, unit: c.unit + (1 - c.unit) / 2 };
        return delayOf(higher) >= delayOf(c);
      }),
    ).toEqual([]);
  });

  it('has a non-decreasing ceiling across attempts', () => {
    expect(
      violations(
        sample,
        (c) => backoffCeiling(c.attempt + 1, c.options) >= backoffCeiling(c.attempt, c.options),
      ),
    ).toEqual([]);
  });

  it('covers the whole jitter range rather than clustering', () => {
    const random = seededRandom(42);
    const delays = Array.from({ length: RUNS }, () => fullJitterDelay(3, random));
    const ceiling = backoffCeiling(3, { baseMs: 250, capMs: 5_000 });
    const buckets = new Array<number>(10).fill(0);
    for (const delay of delays) {
      const index = Math.min(9, Math.floor((delay / ceiling) * 10));
      buckets[index] = (buckets[index] ?? 0) + 1;
    }
    // Uniform would put RUNS / 10 in each decile; allow ±15 %.
    expect(buckets.every((n) => Math.abs(n - RUNS / 10) < RUNS * 0.015)).toBe(true);
  });
});
