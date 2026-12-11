import { describe, expect, it } from 'vitest';
import {
  DEFAULT_JOB_BACKOFF,
  MIN_RETRY_DELAY_MS,
  backoffCeilingMs,
  backoffProblem,
  retryDelayMs,
} from './backoff.js';

/** mulberry32: a small seeded PRNG, so every property run is reproducible. */
function seeded(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4_294_967_296;
  };
}

describe('retryDelayMs (S02-AC-031)', () => {
  it('stays within 1 s ≤ d ≤ max(1 s, min(cap, base·2^(n−1))) for random backoffs and attempts', () => {
    // Plain checks in the loop: 100,000 samples through `expect` are too slow for a unit test.
    const violations: string[] = [];
    for (let seed = 1; seed <= 200; seed += 1) {
      const random = seeded(seed);
      const baseMs = 1 + Math.floor(random() * 10_000);
      const capMs = baseMs + Math.floor(random() * 3_600_000);
      const backoff = { baseMs, capMs };
      for (let attempt = 1; attempt <= 25; attempt += 1) {
        const ceiling = Math.max(MIN_RETRY_DELAY_MS, Math.min(capMs, baseMs * 2 ** (attempt - 1)));
        for (let draw = 0; draw < 20; draw += 1) {
          const d = retryDelayMs(attempt, backoff, random);
          if (!Number.isInteger(d) || d < MIN_RETRY_DELAY_MS || d > ceiling) {
            violations.push(`seed ${String(seed)} attempt ${String(attempt)}: ${String(d)}`);
          }
        }
      }
    }
    expect(violations).toEqual([]);
  });

  it('reaches both ends of the window at the extremes of the random source', () => {
    const backoff = { baseMs: 2_000, capMs: 60_000 };
    expect(retryDelayMs(3, backoff, () => 0)).toBe(MIN_RETRY_DELAY_MS);
    expect(retryDelayMs(3, backoff, () => 0.999_999_999_9)).toBe(8_000);
    expect(retryDelayMs(10, backoff, () => 0.999_999_999_9)).toBe(60_000);
  });

  it('spreads delays over the window (full jitter), not around a fixed step', () => {
    const random = seeded(42);
    const backoff = { baseMs: 1_000, capMs: 1_000_000 };
    const samples = Array.from({ length: 2_000 }, () => retryDelayMs(8, backoff, random));
    const ceiling = backoffCeilingMs(8, backoff);
    const mean = samples.reduce((sum, d) => sum + d, 0) / samples.length;
    expect(mean).toBeGreaterThan(ceiling * 0.45);
    expect(mean).toBeLessThan(ceiling * 0.55);
    const quartiles = [0, 0, 0, 0];
    for (const d of samples) quartiles[Math.min(3, Math.floor((d / (ceiling + 1)) * 4))]! += 1;
    for (const count of quartiles) expect(count).toBeGreaterThan(400);
  });

  it('never exceeds the window even when the source misbehaves', () => {
    const backoff = { baseMs: 2_000, capMs: 10_000 };
    for (const value of [1, 1.5, -1, Number.NaN, Number.POSITIVE_INFINITY]) {
      const d = retryDelayMs(2, backoff, () => value);
      expect(d).toBeGreaterThanOrEqual(MIN_RETRY_DELAY_MS);
      expect(d).toBeLessThanOrEqual(4_000);
    }
  });

  it('keeps the 1 s floor when the window is smaller than a second', () => {
    expect(retryDelayMs(1, { baseMs: 10, capMs: 50 }, () => 0.9)).toBe(MIN_RETRY_DELAY_MS);
  });

  it('rejects attempts below 1', () => {
    expect(() => retryDelayMs(0, DEFAULT_JOB_BACKOFF)).toThrow(RangeError);
    expect(() => backoffCeilingMs(1.5, DEFAULT_JOB_BACKOFF)).toThrow(RangeError);
  });
});

describe('backoffProblem', () => {
  it('accepts the default and rejects inverted or unbounded windows', () => {
    expect(backoffProblem(DEFAULT_JOB_BACKOFF)).toBeNull();
    expect(backoffProblem({ baseMs: 0, capMs: 10 })).toMatch(/baseMs/);
    expect(backoffProblem({ baseMs: 10, capMs: 5 })).toMatch(/capMs/);
    expect(backoffProblem({ baseMs: 10, capMs: 90_000_000 })).toMatch(/capMs/);
    expect(backoffProblem({ baseMs: 1.5, capMs: 10 })).toMatch(/baseMs/);
  });
});
