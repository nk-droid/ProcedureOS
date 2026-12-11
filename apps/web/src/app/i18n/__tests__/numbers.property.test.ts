import { DECIMAL_STRING_PATTERN } from '@procedureos/contracts';
import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import {
  CANONICAL_DECIMAL,
  canonicalDateOnly,
  formatCanonicalDecimal,
  formatDateOnly,
  instantToDateOnly,
  numberSymbols,
  parseLocaleDecimal,
} from '../numbers.js';

const LOCALES = ['en', 'de-DE', 'fr-FR', 'ja-JP', 'en-IN', 'de-CH'] as const;

/** D-23 canonical decimals other than negative zero, which canonicalizes to `0`. */
const canonicalDecimal = fc
  .stringMatching(/^-?(?:0|[1-9]\d{0,24})(?:\.\d{1,12})?$/)
  .filter((value) => !/^-0(?:\.0+)?$/.test(value));

describe('CANONICAL_DECIMAL', () => {
  it('matches the contracts DECIMAL_STRING_PATTERN (D-23)', () => {
    expect(CANONICAL_DECIMAL.source).toBe(DECIMAL_STRING_PATTERN.source);
    expect(CANONICAL_DECIMAL.flags).toBe(DECIMAL_STRING_PATTERN.flags);
  });
});

describe('locale decimals (S17-DR-064)', () => {
  it('round-trips every canonical decimal through format and parse in each locale', () => {
    fc.assert(
      fc.property(canonicalDecimal, fc.constantFrom(...LOCALES), (value, locale) => {
        expect(parseLocaleDecimal(formatCanonicalDecimal(value, locale), locale)).toStrictEqual({
          ok: true,
          value,
        });
      }),
      { numRuns: 2_000 },
    );
  });

  it('parses and formats 1.234,5 in de-DE as 1234.5 (S17-AC-033)', () => {
    expect(parseLocaleDecimal('1.234,5', 'de-DE')).toStrictEqual({ ok: true, value: '1234.5' });
    expect(formatCanonicalDecimal('1234.5', 'de-DE')).toBe('1.234,5');
    expect(parseLocaleDecimal('1234,5', 'de-DE')).toStrictEqual({ ok: true, value: '1234.5' });
  });

  it('rejects a group separator off a group boundary instead of guessing', () => {
    expect(parseLocaleDecimal('1.5', 'de-DE')).toStrictEqual({ ok: false, reason: 'INVALID' });
    expect(parseLocaleDecimal('12,34', 'en')).toStrictEqual({ ok: false, reason: 'INVALID' });
    expect(parseLocaleDecimal('1,234.5', 'de-DE')).toStrictEqual({ ok: false, reason: 'INVALID' });
  });

  it('accepts typed spaces and apostrophes for locale group separators', () => {
    expect(parseLocaleDecimal('1 234,5', 'fr-FR')).toStrictEqual({ ok: true, value: '1234.5' });
    expect(parseLocaleDecimal("1'234.5", 'de-CH')).toStrictEqual({ ok: true, value: '1234.5' });
    expect(parseLocaleDecimal('12,34,567', 'en-IN')).toStrictEqual({ ok: true, value: '1234567' });
  });

  it('normalizes signs, leading zeros and negative zero', () => {
    expect(parseLocaleDecimal('-0', 'en')).toStrictEqual({ ok: true, value: '0' });
    expect(parseLocaleDecimal('−12.5', 'en')).toStrictEqual({ ok: true, value: '-12.5' });
    expect(parseLocaleDecimal('007', 'en')).toStrictEqual({ ok: true, value: '7' });
    expect(parseLocaleDecimal('0.50', 'en')).toStrictEqual({ ok: true, value: '0.50' });
  });

  it.each(['', '  '])('reports %j as empty', (input) => {
    expect(parseLocaleDecimal(input, 'en')).toStrictEqual({ ok: false, reason: 'EMPTY' });
  });

  it.each(['abc', '1e5', '1.', '.5', '1..2', '--1', '12a'])('rejects %j', (input) => {
    expect(parseLocaleDecimal(input, 'en')).toStrictEqual({ ok: false, reason: 'INVALID' });
  });

  it('keeps digits a float would lose', () => {
    expect(formatCanonicalDecimal('12345678901234567890.123456789', 'en')).toBe(
      '12,345,678,901,234,567,890.123456789',
    );
  });

  it('refuses to format a non-canonical value', () => {
    expect(() => formatCanonicalDecimal('1,5', 'en')).toThrow(RangeError);
  });

  it('derives separators from Intl', () => {
    expect(numberSymbols('de-DE')).toMatchObject({ group: '.', decimal: ',' });
    expect(numberSymbols('en-IN')).toMatchObject({ primaryGroup: 3, secondaryGroup: 2 });
  });
});

describe('date-only values', () => {
  it('accepts real calendar dates only', () => {
    expect(canonicalDateOnly('2026-02-28')).toBe('2026-02-28');
    expect(canonicalDateOnly(' 2028-02-29 ')).toBe('2028-02-29');
    expect(canonicalDateOnly('2026-02-29')).toBeUndefined();
    expect(canonicalDateOnly('2026-13-01')).toBeUndefined();
    expect(canonicalDateOnly('16.12.2026')).toBeUndefined();
  });

  it('takes the calendar date of an instant in the effective timezone', () => {
    expect(instantToDateOnly('2026-12-16T23:30:00Z', 'UTC')).toBe('2026-12-16');
    expect(instantToDateOnly('2026-12-16T23:30:00Z', 'Europe/Berlin')).toBe('2026-12-17');
    expect(instantToDateOnly('2026-12-16T02:00:00Z', 'America/New_York')).toBe('2026-12-15');
  });

  it('formats a date-only value without shifting it through a timezone', () => {
    expect(formatDateOnly('2026-12-16', 'de-DE')).toBe('16.12.2026');
    expect(formatDateOnly('2026-12-16', 'en')).toBe('Dec 16, 2026');
    expect(() => formatDateOnly('2026-02-30', 'en')).toThrow(RangeError);
  });
});
