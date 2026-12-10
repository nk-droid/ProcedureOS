import { describe, expect, it } from 'vitest';
import { INSTANT_PATTERN } from '@procedureos/contracts';
import { SystemClock } from './system-clock.js';

const wall = (...readings: number[]) => {
  let i = 0;
  return () => readings[Math.min(i++, readings.length - 1)] ?? 0;
};

describe('SystemClock', () => {
  it('reads the wall clock as a UTC millisecond instant', () => {
    const before = Date.now();
    const now = new SystemClock().now();
    expect(now).toMatch(INSTANT_PATTERN);
    expect(Date.parse(now)).toBeGreaterThanOrEqual(before);
    expect(new SystemClock({ wallMs: () => 0 }).now()).toBe('1970-01-01T00:00:00.000Z');
  });

  it('never returns an earlier instant when wall time regresses (S02-AC-038)', () => {
    const regressions: number[] = [];
    const clock = new SystemClock({
      wallMs: wall(5_000, 6_000, 4_000, 5_500, 6_000, 7_000),
      onRegression: (ms) => regressions.push(ms),
    });
    const readings = Array.from({ length: 6 }, () => clock.now());
    expect(readings.map((r) => Date.parse(r))).toEqual([5_000, 6_000, 6_000, 6_000, 6_000, 7_000]);
    expect(regressions).toEqual([2_000, 500]);
    expect(clock.regressions).toBe(2);
  });

  it('is non-decreasing under random wall-clock jitter', () => {
    let t = 1_700_000_000_000;
    const clock = new SystemClock({ wallMs: () => (t += Math.floor(Math.random() * 21) - 10) });
    let previous = clock.now();
    for (let i = 0; i < 10_000; i += 1) {
      const next = clock.now();
      expect(next >= previous).toBe(true);
      previous = next;
    }
  });
});
