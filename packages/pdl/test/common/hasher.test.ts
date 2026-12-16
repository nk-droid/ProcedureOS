import { readdirSync, readFileSync } from 'node:fs';
import { CanonicalJsonError } from '@procedureos/contracts';
import canonicalizeReference from 'canonicalize';
import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import {
  canonicalizePdl,
  if03Hasher,
  pdlHasher,
  PDL_CANONICAL_MAX_DEPTH,
} from '../../src/common/hasher.js';

/**
 * T06-003 / requirements A-04: the PDL hasher is byte-identical to IF-03 on the RFC 8785 vectors
 * and on 10,000 generated values, and extends only the nesting depth.
 */
const RUNS = 10_000;
const VECTORS = new URL('../../../contracts/test/fixtures/rfc8785/', import.meta.url);
const names = readdirSync(new URL('input/', VECTORS)).map((file) => file.replace(/\.json$/, ''));

function nested(depth: number): unknown {
  let value: unknown = 'leaf';
  for (let i = 0; i < depth; i++) value = i % 2 === 0 ? [value] : { k: value };
  return value;
}

function failure(run: () => unknown): { reason: string; path: string } | null {
  try {
    run();
    return null;
  } catch (error) {
    if (!(error instanceof CanonicalJsonError)) throw error;
    return { reason: error.reason, path: error.path };
  }
}

describe('RFC 8785 vectors', () => {
  it('covers the six upstream vectors', () => {
    expect(names.sort()).toEqual(['arrays', 'french', 'structures', 'unicode', 'values', 'weird']);
  });

  it.each(names)('canonicalizes %s.json identically with both hashers', (name) => {
    const input: unknown = JSON.parse(readFileSync(new URL(`input/${name}.json`, VECTORS), 'utf8'));
    const expected = readFileSync(new URL(`output/${name}.json`, VECTORS), 'utf8');
    expect(pdlHasher.canonicalize(input)).toBe(expected);
    expect(if03Hasher.canonicalize(input)).toBe(expected);
    expect(pdlHasher.hashCanonical(input)).toBe(if03Hasher.hashCanonical(input));
  });
});

describe('edge cases', () => {
  it('serializes -0 as 0 and large magnitudes in exponent form', () => {
    expect(pdlHasher.canonicalize([-0, 1e21, 1e-7, 5e-324, 2 ** 53])).toBe(
      '[0,1e+21,1e-7,5e-324,9007199254740992]',
    );
  });

  it('sorts astral-plane keys by UTF-16 code units', () => {
    // U+1F600 is the surrogate pair D83D DE00, so it sorts before U+FB33 despite the higher code point.
    const value = Object.fromEntries([
      ['\u{1F600}', 1],
      ['\uFB33', 2],
      ['a', 3],
      ['\u20AC', 4],
    ]);
    expect(pdlHasher.canonicalize(value)).toBe('{"a":3,"\u20AC":4,"\u{1F600}":1,"\uFB33":2}');
    expect(pdlHasher.canonicalize(value)).toBe(if03Hasher.canonicalize(value));
  });

  it.each([
    ['NaN', { a: Number.NaN }, 'NON_FINITE_NUMBER', '$.a'],
    ['Infinity', [1, Number.POSITIVE_INFINITY], 'NON_FINITE_NUMBER', '$[1]'],
    ['undefined', { a: undefined }, 'UNDEFINED', '$.a'],
    ['lone surrogate value', ['\uD800'], 'LONE_SURROGATE', '$[0]'],
    ['lone surrogate key', { '\uDC00': 1 }, 'LONE_SURROGATE', '$.\uDC00'],
    ['Map', { m: new Map() }, 'NON_PLAIN_OBJECT', '$.m'],
    ['bigint', { b: 1n }, 'BIGINT', '$.b'],
  ])('rejects %s exactly like IF-03', (_name, value, reason, path) => {
    expect(failure(() => pdlHasher.canonicalize(value))).toEqual({ reason, path });
    expect(failure(() => if03Hasher.canonicalize(value))).toEqual({ reason, path });
  });

  it('accepts null-prototype objects as plain objects', () => {
    const bare = Object.create(null) as Record<string, unknown>;
    bare['b'] = 1;
    bare['a'] = [true, null];
    expect(pdlHasher.canonicalize(bare)).toBe('{"a":[true,null],"b":1}');
    expect(pdlHasher.hashCanonical(bare)).toBe(pdlHasher.hashCanonical({ a: [true, null], b: 1 }));
  });

  it('formats sha256:<64 lowercase hex> and hashes text as UTF-8', () => {
    expect(pdlHasher.hashText('')).toBe(
      'sha256:e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855',
    );
    expect(pdlHasher.hashCanonical({ b: 1, a: 'é' })).toBe(pdlHasher.hashText('{"a":"é","b":1}'));
  });
});

describe('depth', () => {
  it('extends IF-03 from 32 to the 64-level PDL parse limit', () => {
    expect(PDL_CANONICAL_MAX_DEPTH).toBe(64);
    expect(failure(() => if03Hasher.canonicalize(nested(32)))).toBeNull();
    expect(failure(() => if03Hasher.canonicalize(nested(33)))?.reason).toBe('MAX_DEPTH');
    for (const depth of [33, 48, 64]) {
      expect(canonicalizePdl(nested(depth))).toBe(canonicalizeReference(nested(depth)));
    }
    expect(failure(() => canonicalizePdl(nested(65)))?.reason).toBe('MAX_DEPTH');
  });

  it('agrees with IF-03 on the depth limit when given the same bound', () => {
    expect(failure(() => canonicalizePdl(nested(33), 32))).toEqual(
      failure(() => if03Hasher.canonicalize(nested(33))),
    );
  });
});

describe('parity properties (10,000 runs each)', () => {
  it('matches IF-03 and the RFC 8785 reference on generated JSON values', () => {
    fc.assert(
      fc.property(fc.jsonValue({ maxDepth: 6, stringUnit: 'binary' }), (value) => {
        const text = pdlHasher.canonicalize(value);
        expect(text).toBe(if03Hasher.canonicalize(value));
        expect(text).toBe(canonicalizeReference(value));
        expect(pdlHasher.hashCanonical(value)).toBe(if03Hasher.hashCanonical(value));
      }),
      { numRuns: RUNS },
    );
  });

  it('matches IF-03 on every finite double and on arbitrary UTF-16 strings', () => {
    fc.assert(
      fc.property(
        fc.double({ noNaN: true, noDefaultInfinity: true }),
        fc.string({ unit: 'binary' }),
        (n, s) => {
          expect(pdlHasher.canonicalize([n, s, { [s]: n }])).toBe(
            if03Hasher.canonicalize([n, s, { [s]: n }]),
          );
        },
      ),
      { numRuns: RUNS },
    );
  });

  it('fails exactly where IF-03 fails, including on lone surrogates', () => {
    fc.assert(
      fc.property(
        fc.string({ unit: 'binary-ascii' }),
        fc.string({
          unit: fc.integer({ min: 0xd7f0, max: 0xe010 }).map((c) => String.fromCharCode(c)),
        }),
        (a, b) => {
          const value = { [a]: [b] };
          expect(failure(() => pdlHasher.canonicalize(value))).toEqual(
            failure(() => if03Hasher.canonicalize(value)),
          );
        },
      ),
      { numRuns: RUNS },
    );
  });
});
