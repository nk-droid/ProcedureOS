import { describe, expect, it } from 'vitest';
import { inputTimeZone, wallTimeToInstant, zoneOffsetMs } from '../zonedTime.js';

describe('wall-clock input in the effective timezone (design §5.7.5)', () => {
  it('reads a datetime-local value in the given zone', () => {
    expect(wallTimeToInstant('2026-12-20T09:30', 'UTC')).toBe('2026-12-20T09:30:00.000Z');
    expect(wallTimeToInstant('2026-12-20T09:30', 'Asia/Kolkata')).toBe('2026-12-20T04:00:00.000Z');
    expect(wallTimeToInstant('2026-07-01T09:30:15', 'Europe/Berlin')).toBe(
      '2026-07-01T07:30:15.000Z',
    );
    expect(wallTimeToInstant('2026-12-20T09:30', 'America/New_York')).toBe(
      '2026-12-20T14:30:00.000Z',
    );
  });

  it('takes the earlier instant of a time a clock change repeats', () => {
    // 01:30 happens twice in New York on 1 Nov 2026: EDT (05:30Z), then EST (06:30Z).
    expect(wallTimeToInstant('2026-11-01T01:30', 'America/New_York')).toBe(
      '2026-11-01T05:30:00.000Z',
    );
  });

  it('reads a time a clock change skips with the offset in force after it', () => {
    // 02:30 does not exist in New York on 8 Mar 2026; EDT (UTC−4) applies.
    expect(wallTimeToInstant('2026-03-08T02:30', 'America/New_York')).toBe(
      '2026-03-08T06:30:00.000Z',
    );
  });

  it('refuses values that are not calendar dates and times, and unknown zones', () => {
    for (const value of ['', '2026-02-30T10:00', '2026-12-20T24:00', '2026-12-20', 'soon']) {
      expect(wallTimeToInstant(value, 'UTC')).toBeNull();
    }
    expect(wallTimeToInstant('2026-12-20T09:30', 'Mars/Olympus_Mons')).toBeNull();
  });

  it('measures zone offsets, including half-hour zones', () => {
    const at = Date.parse('2026-12-20T00:00:00.000Z');
    expect(zoneOffsetMs(at, 'UTC')).toBe(0);
    expect(zoneOffsetMs(at, 'Asia/Kolkata')).toBe(5.5 * 3_600_000);
    expect(zoneOffsetMs(at + 250, 'America/New_York')).toBe(-5 * 3_600_000);
  });

  it("uses the page's zone, else the browser's", () => {
    expect(inputTimeZone('Europe/Berlin')).toBe('Europe/Berlin');
    expect(inputTimeZone(undefined)).toBe(Intl.DateTimeFormat().resolvedOptions().timeZone);
  });
});
