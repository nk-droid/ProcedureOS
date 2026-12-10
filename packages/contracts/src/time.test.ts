import { describe, expect, it } from 'vitest';
import { formatInstant, parseInstant, parseIsoDuration } from './time.js';

describe('parseInstant', () => {
  it('accepts canonical UTC instants with milliseconds', () => {
    expect(parseInstant('2026-12-16T09:30:00.000Z')).toEqual({
      ok: true,
      value: '2026-12-16T09:30:00.000Z',
    });
    expect(parseInstant('2028-02-29T23:59:59.999Z').ok).toBe(true);
  });

  it.each([
    '2026-12-16T09:30:00Z',
    '2026-12-16T09:30:00.000+05:30',
    '2026-12-16 09:30:00.000Z',
    '2026-12-16',
    '',
  ])('rejects non-canonical %j', (value) => {
    expect(parseInstant(value)).toEqual({ ok: false, reason: 'MALFORMED' });
  });

  it.each(['2026-02-30T00:00:00.000Z', '2026-13-01T00:00:00.000Z', '2026-12-16T24:00:00.000Z'])(
    'rejects calendar-invalid %j',
    (value) => {
      expect(parseInstant(value)).toEqual({ ok: false, reason: 'INVALID_DATE' });
    },
  );

  it('round-trips formatInstant', () => {
    const instant = formatInstant(new Date(Date.UTC(2026, 11, 16, 9, 30)));
    expect(instant).toBe('2026-12-16T09:30:00.000Z');
    expect(parseInstant(instant).ok).toBe(true);
  });
});

describe('parseIsoDuration', () => {
  it.each(['PT120S', 'P7D', 'P1Y2M3W4DT5H6M7.5S', 'PT0S', 'P1W'])('accepts %j', (value) => {
    expect(parseIsoDuration(value)).toEqual({ ok: true, value });
  });

  it.each(['P', 'PT', 'P1DT', '120S', 'PT1.S', 'pt120s', '-PT1S', 'P1H'])('rejects %j', (value) => {
    expect(parseIsoDuration(value)).toEqual({ ok: false, reason: 'MALFORMED' });
  });
});
