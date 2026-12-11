import { describe, expect, it } from 'vitest';
import type { Instant } from '@procedureos/contracts';
import { testIntl } from '../../test/intl.js';
import { formatDuration, formatRelative, relativeParts } from './formatDuration.js';

const intl = testIntl();
const NOW = '2026-12-16T09:30:00.000Z' as Instant;
const ago = (seconds: number): Instant =>
  new Date(Date.parse(NOW) - seconds * 1000).toISOString() as Instant;

describe('formatDuration', () => {
  it.each([
    [900, '15 minutes'],
    [60, '1 minute'],
    [3_600, '1 hour'],
    [7_200, '2 hours'],
    [5_400, '90 minutes'],
    [86_400, '1 day'],
    [45, '45 seconds'],
    [1, '1 second'],
  ])('formats %i seconds as "%s"', (seconds, expected) => {
    expect(formatDuration(intl, seconds)).toBe(expected);
  });

  it.each([0, -60, 1.5, Number.NaN, Number.POSITIVE_INFINITY])('omits %s', (seconds) => {
    expect(formatDuration(intl, seconds)).toBeNull();
  });
});

describe('relativeParts and formatRelative', () => {
  it.each([
    [0, { value: 0, unit: 'second' }, 'now'],
    [42, { value: -42, unit: 'second' }, '42 seconds ago'],
    [300, { value: -5, unit: 'minute' }, '5 minutes ago'],
    [8_100, { value: -2, unit: 'hour' }, '2 hours ago'],
    [86_400, { value: -1, unit: 'day' }, 'yesterday'],
    [3 * 86_400, { value: -3, unit: 'day' }, '3 days ago'],
  ] as const)('%i seconds ago', (seconds, parts, text) => {
    expect(relativeParts(ago(seconds), NOW)).toEqual(parts);
    expect(formatRelative(intl, ago(seconds), NOW)).toBe(text);
  });

  it('reads a check in the future (clock skew) as now', () => {
    expect(formatRelative(intl, ago(-120), NOW)).toBe('now');
  });

  it('returns null for an unreadable instant', () => {
    expect(relativeParts('not-a-time' as Instant, NOW)).toBeNull();
    expect(formatRelative(intl, ago(60), 'later' as Instant)).toBeNull();
  });
});
