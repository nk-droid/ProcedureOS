import { describe, expect, it } from 'vitest';
import {
  INTERACTIVE_BACKOFF,
  backoffCeiling,
  fullJitterDelay,
  parseHttpDate,
  parseRetryAfter,
} from './backoff.js';

const NOW = Date.parse('2026-12-10T12:00:00.000Z');

describe('parseRetryAfter', () => {
  it.each([
    ['0', 0],
    ['2', 2_000],
    ['30', 30_000],
    [' 5 ', 5_000],
    ['9999999999', 9_999_999_999_000],
  ])('reads delay-seconds %j', (value, expected) => {
    expect(parseRetryAfter(value, NOW)).toBe(expected);
  });

  it('reads an IMF-fixdate relative to now', () => {
    expect(parseRetryAfter('Thu, 10 Dec 2026 12:00:07 GMT', NOW)).toBe(7_000);
  });

  it('reads the obsolete RFC 850 and asctime forms', () => {
    expect(parseRetryAfter('Thursday, 10-Dec-26 12:00:03 GMT', NOW)).toBe(3_000);
    expect(parseRetryAfter('Thu Dec 10 12:00:04 2026', NOW)).toBe(4_000);
    expect(parseRetryAfter('Thu Dec  3 12:00:00 2026', NOW)).toBe(0);
  });

  it('treats a date in the past as no wait', () => {
    expect(parseRetryAfter('Wed, 09 Dec 2026 12:00:00 GMT', NOW)).toBe(0);
  });

  it.each([
    null,
    undefined,
    '',
    '-1',
    '-30',
    '1.5',
    '+3',
    '1e3',
    '0x10',
    '12345678901',
    'soon',
    '2 seconds',
    'Thu, 32 Dec 2026 12:00:00 GMT',
    'Thu, 31 Feb 2026 12:00:00 GMT',
    'Thu, 10 Dec 2026 25:00:00 GMT',
    'Thu, 10 Dec 2026 12:00:00 UTC',
    '2026-12-10T12:00:05Z',
    'Infinity',
    'NaN',
  ])('ignores garbage or negative value %j', (value) => {
    expect(parseRetryAfter(value, NOW)).toBeUndefined();
  });
});

describe('parseHttpDate', () => {
  it('rejects calendar-invalid dates instead of rolling them over', () => {
    expect(parseHttpDate('Sat, 29 Feb 2025 00:00:00 GMT')).toBeUndefined();
    expect(parseHttpDate('Thu, 29 Feb 2024 00:00:00 GMT')).toBe(Date.UTC(2024, 1, 29));
  });
});

describe('fullJitterDelay', () => {
  it('doubles the ceiling per attempt from a 250 ms base up to the cap', () => {
    expect([0, 1, 2, 3, 4, 5, 6].map((a) => backoffCeiling(a, INTERACTIVE_BACKOFF))).toEqual([
      250, 500, 1_000, 2_000, 4_000, 5_000, 5_000,
    ]);
  });

  it('spans [0, ceiling) for random in [0, 1)', () => {
    expect(fullJitterDelay(1, () => 0)).toBe(0);
    expect(fullJitterDelay(1, () => 0.5)).toBe(250);
    expect(fullJitterDelay(1, () => 0.999_999)).toBe(499);
  });

  it('never waits less than Retry-After', () => {
    expect(fullJitterDelay(0, () => 0.9, INTERACTIVE_BACKOFF, 2_000)).toBe(2_000);
    expect(fullJitterDelay(4, () => 0.9, INTERACTIVE_BACKOFF, 100)).toBe(3_600);
  });

  it('clamps a misbehaving random source', () => {
    expect(fullJitterDelay(0, () => 1)).toBe(249);
    expect(fullJitterDelay(0, () => -3)).toBe(0);
    expect(fullJitterDelay(0, () => Number.NaN)).toBe(0);
  });
});
