import { describe, expect, it } from 'vitest';
import { CANONICAL_JSON_MAX_DEPTH, CanonicalJsonError, canonicalize } from './canonical-json.js';

function nested(depth: number): unknown {
  let value: unknown = 0;
  for (let i = 0; i < depth; i++) value = [value];
  return value;
}

const holey: unknown[] = [1];
holey[2] = 3;

class Point {
  readonly x = 1;
}

function failure(value: unknown): { reason: string; path: string } | undefined {
  try {
    canonicalize(value);
    return undefined;
  } catch (error) {
    if (!(error instanceof CanonicalJsonError)) throw error;
    return { reason: error.reason, path: error.path };
  }
}

describe('canonicalize', () => {
  it('drops whitespace and sorts keys recursively', () => {
    expect(canonicalize({ b: [3, { z: 1, a: 2 }], a: 'x' })).toBe(
      '{"a":"x","b":[3,{"a":2,"z":1}]}',
    );
  });

  it('sorts keys by UTF-16 code units, not code points', () => {
    expect(canonicalize({ '�': 1, '\u{1F600}': 2 })).toBe('{"\u{1F600}":2,"�":1}');
  });

  it.each([
    [-0, '0'],
    [1e21, '1e+21'],
    [1e-7, '1e-7'],
    [0.1, '0.1'],
    [123456789012345680000, '123456789012345680000'],
    [5e-324, '5e-324'],
  ])('serializes %d as %s', (value, expected) => {
    expect(canonicalize(value)).toBe(expected);
  });

  it('escapes only what RFC 8785 requires', () => {
    expect(canonicalize('\u0000\b\t\n\f\r\u001f"\\/\u007fé')).toBe(
      '"\\u0000\\b\\t\\n\\f\\r\\u001f\\"\\\\/\u007fé"',
    );
  });

  it('accepts null-prototype objects', () => {
    const value = Object.assign(Object.create(null) as object, { b: 1, a: null });
    expect(canonicalize(value)).toBe('{"a":null,"b":1}');
  });

  it.each([
    ['undefined', undefined, 'UNDEFINED', '$'],
    ['undefined property', { a: undefined }, 'UNDEFINED', '$.a'],
    ['array hole', holey, 'UNDEFINED', '$[1]'],
    ['function', { f: () => 1 }, 'FUNCTION', '$.f'],
    ['symbol', Symbol('s'), 'SYMBOL', '$'],
    ['symbol key', { [Symbol('s')]: 1 }, 'SYMBOL', '$'],
    ['bigint', 1n, 'BIGINT', '$'],
    ['NaN', Number.NaN, 'NON_FINITE_NUMBER', '$'],
    ['Infinity', [Number.POSITIVE_INFINITY], 'NON_FINITE_NUMBER', '$[0]'],
    ['Date', new Date('2026-12-16T09:30:00.000Z'), 'NON_PLAIN_OBJECT', '$'],
    ['Map', new Map(), 'NON_PLAIN_OBJECT', '$'],
    ['Set', new Set(), 'NON_PLAIN_OBJECT', '$'],
    ['class instance', new Point(), 'NON_PLAIN_OBJECT', '$'],
    ['boxed number', Object(1) as unknown, 'NON_PLAIN_OBJECT', '$'],
    ['lone high surrogate', 'a\uD800', 'LONE_SURROGATE', '$'],
    ['lone low surrogate key', { '\uDC00': 1 }, 'LONE_SURROGATE', '$.\uDC00'],
  ])('rejects %s', (_label, value, reason, path) => {
    expect(failure(value)).toEqual({ reason, path });
  });

  it('allows the maximum nesting depth and rejects one more', () => {
    expect(canonicalize(nested(CANONICAL_JSON_MAX_DEPTH))).toBe(
      `${'['.repeat(CANONICAL_JSON_MAX_DEPTH)}0${']'.repeat(CANONICAL_JSON_MAX_DEPTH)}`,
    );
    expect(failure(nested(CANONICAL_JSON_MAX_DEPTH + 1))?.reason).toBe('MAX_DEPTH');
  });

  it('rejects cycles through the depth limit', () => {
    const cycle: Record<string, unknown> = {};
    cycle['self'] = cycle;
    expect(failure(cycle)?.reason).toBe('MAX_DEPTH');
  });
});
