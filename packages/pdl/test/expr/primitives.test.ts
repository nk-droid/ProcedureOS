import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { canonicalDecimal, Decimal, parseDecimal } from '../../src/expr/decimal.js';
import { compileRegex, REGEX_LIMITS } from '../../src/expr/regex.js';
import {
  formatDatetime,
  formatDuration,
  parseDatetime,
  parseDuration,
} from '../../src/expr/time.js';

function regex(pattern: string) {
  const compiled = compileRegex(pattern);
  if (!compiled.ok) throw new Error(`${pattern}: ${compiled.error.detail}`);
  return compiled.regex;
}

const atom = fc.constantFrom(
  'a',
  'b',
  '0',
  '.',
  '[ab]',
  '[^a]',
  '[a-c0-9]',
  '\\d',
  '\\w',
  '\\s',
  '\\.',
);
const pattern: fc.Arbitrary<string> = fc.letrec<{ re: string }>((tie) => ({
  re: fc.oneof(
    { depthSize: 'small', withCrossShrink: true },
    atom,
    fc.tuple(tie('re'), tie('re')).map(([a, b]) => `${a}${b}`),
    fc.tuple(tie('re'), tie('re')).map(([a, b]) => `(${a}|${b})`),
    fc
      .tuple(tie('re'), fc.constantFrom('*', '+', '?', '{2}', '{1,3}', '{0,}'))
      .map(([a, q]) => `(${a})${q}`),
    tie('re').map((a) => `^${a}`),
    tie('re').map((a) => `${a}$`),
  ),
})).re;

describe('safe regex (design §4.4.7)', () => {
  it('agrees with ECMAScript RegExp on generated patterns and inputs', () => {
    fc.assert(
      fc.property(
        pattern,
        fc.array(fc.constantFrom('a', 'b', '0', ' ', '.', '\n', 'é', '😀'), { maxLength: 10 }),
        (source, chars) => {
          const input = chars.join('');
          expect(regex(source).test(input)).toBe(new RegExp(source, 'u').test(input));
        },
      ),
      { numRuns: 3_000 },
    );
  });

  it('matches (a+)+$ against a hostile input in linear time', () => {
    const input = `${'a'.repeat(4_000)}b`;
    const started = performance.now();
    expect(regex('(a+)+$').test(input)).toBe(false);
    expect(regex('(a+)+$').test(`${input}a`)).toBe(true);
    // Backtracking would need 2^4000 steps; the bound only separates that from linear work.
    expect(performance.now() - started).toBeLessThan(2_000);
  });

  it.each([
    ['(?=a)', 'lookaround'],
    ['(?:a)', 'lookaround'],
    ['(a)\\1', 'backreferences'],
    ['a*?', 'lazy'],
    ['a+?', 'lazy'],
    ['\\p{L}', 'unsupported escape'],
    ['\\bword', 'unsupported escape'],
    ['[z-a]', 'out of order'],
    ['[]', 'empty'],
    ['(a', 'unterminated'],
    ['a)', 'unmatched'],
    ['*a', 'nothing to repeat'],
    ['^*', 'nothing to repeat'],
    ['a**', 'quantifier'],
    ['a{2', 'incomplete'],
    ['{', 'escape'],
    ['[\\D]', 'inside a class'],
  ])('rejects %s', (source, detail) => {
    const compiled = compileRegex(source);
    expect(compiled.ok).toBe(false);
    expect(compiled.ok ? '' : compiled.error.detail).toContain(detail);
  });

  it('enforces the pattern, repetition and state limits (S06-DR-028)', () => {
    const limit = (source: string) => {
      const compiled = compileRegex(source);
      return compiled.ok ? 'ok' : compiled.error.kind;
    };
    expect(limit('a'.repeat(REGEX_LIMITS.patternChars + 1))).toBe('limit');
    expect(limit('a{1,101}')).toBe('limit');
    expect(limit('(a{100}){100}')).toBe('limit');
    expect(limit('a{100}')).toBe('ok');
    expect(regex('a{100}').stateCount).toBeLessThanOrEqual(REGEX_LIMITS.states);
  });
});

describe('decimals (S06-DR-031)', () => {
  it('computes in precision 34 with canonical text', () => {
    expect(canonicalDecimal(new Decimal('0.1').plus('0.2'))).toBe('0.3');
    expect(canonicalDecimal(new Decimal(1).div(3))).toBe('0.3333333333333333333333333333333333');
    expect(canonicalDecimal(new Decimal('2.50'))).toBe('2.5');
    expect(canonicalDecimal(new Decimal('-0'))).toBe('0');
    expect(canonicalDecimal(new Decimal('1e40'))).toBe(`1${'0'.repeat(40)}`);
    expect(canonicalDecimal(new Decimal('2.5').toDecimalPlaces(0))).toBe('2');
    expect(canonicalDecimal(new Decimal('3.5').toDecimalPlaces(0))).toBe('4');
  });

  it('parses only plain decimal text', () => {
    expect(parseDecimal('1e3')).toBeNull();
    expect(parseDecimal('01.5')).toBeNull();
    expect(parseDecimal('.5')).toBeNull();
    expect(parseDecimal('-1.50')?.toFixed()).toBe('-1.5');
  });

  it('round-trips canonical text', () => {
    fc.assert(
      fc.property(fc.bigInt(), fc.nat(40), (digits, scale) => {
        const value = new Decimal(digits.toString()).div(new Decimal(10).pow(scale));
        const text = canonicalDecimal(value);
        expect(text).not.toMatch(/e|\.\d*0$/);
        expect(canonicalDecimal(parseDecimal(text) ?? new Decimal(NaN))).toBe(text);
      }),
    );
  });
});

describe('datetimes and durations (S06-DR-032)', () => {
  it.each([
    ['2026-03-01T01:00:00+02:00', '2026-02-28T23:00:00.000Z'],
    ['2024-02-29T12:30:15.123456Z', '2024-02-29T12:30:15.123Z'],
    ['1970-01-01T00:00:00-00:30', '1970-01-01T00:30:00.000Z'],
  ])('normalizes %s to UTC milliseconds', (text, canonical) => {
    const ms = parseDatetime(text);
    expect(ms === null ? null : formatDatetime(ms)).toBe(canonical);
  });

  it.each([
    '2026-01-01T00:00:00',
    '2026-12-31T23:59:60Z',
    '2025-02-29T00:00:00Z',
    '2026-13-01T00:00:00Z',
    '2026-01-01 00:00:00Z',
    '2026-01-01T24:00:00Z',
    '2026-01-01T00:00:00+24:00',
  ])('rejects %s', (text) => {
    expect(parseDatetime(text)).toBeNull();
  });

  it('agrees with Date on generated instants', () => {
    fc.assert(
      fc.property(fc.integer({ min: -62_135_596_800_000, max: 253_402_300_799_999 }), (ms) => {
        const text = formatDatetime(ms);
        expect(text).toBe(new Date(ms).toISOString());
        expect(parseDatetime(text)).toBe(ms);
      }),
      { numRuns: 2_000 },
    );
  });

  it.each([
    ['P1DT2H30M', 95_400_000, 'P1DT2H30M'],
    ['PT36H', 129_600_000, 'P1DT12H'],
    ['PT0.5S', 500, 'PT0.5S'],
    ['PT0S', 0, 'PT0S'],
    ['-PT1M', -60_000, '-PT1M'],
    ['P0D', 0, 'PT0S'],
  ])('parses %s', (text, ms, canonical) => {
    expect(parseDuration(text)).toBe(ms);
    expect(formatDuration(ms)).toBe(canonical);
  });

  it.each(['P1Y', 'P1M', 'P1W', 'P', 'PT', 'P1H', 'PT1.5M', '1D'])('rejects %s', (text) => {
    expect(parseDuration(text)).toBeNull();
  });
});
