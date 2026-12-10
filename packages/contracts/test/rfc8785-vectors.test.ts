import { readFileSync, readdirSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { CanonicalJsonError, canonicalize } from '../src/canonical-json.js';

const VECTORS = new URL('./fixtures/rfc8785/', import.meta.url);
const names = readdirSync(new URL('input/', VECTORS)).map((file) => file.replace(/\.json$/, ''));

/** RFC 8785 Appendix B: IEEE 754 bit pattern → canonical JSON (null: not representable). */
const APPENDIX_B: readonly (readonly [string, string | null])[] = [
  ['0000000000000000', '0'],
  ['8000000000000000', '0'],
  ['0000000000000001', '5e-324'],
  ['8000000000000001', '-5e-324'],
  ['7fefffffffffffff', '1.7976931348623157e+308'],
  ['ffefffffffffffff', '-1.7976931348623157e+308'],
  ['4340000000000000', '9007199254740992'],
  ['c340000000000000', '-9007199254740992'],
  ['4430000000000000', '295147905179352830000'],
  ['7fffffffffffffff', null],
  ['7ff0000000000000', null],
  ['44b52d02c7e14af5', '9.999999999999997e+22'],
  ['44b52d02c7e14af6', '1e+23'],
  ['44b52d02c7e14af7', '1.0000000000000001e+23'],
  ['444b1ae4d6e2ef4e', '999999999999999700000'],
  ['444b1ae4d6e2ef4f', '999999999999999900000'],
  ['444b1ae4d6e2ef50', '1e+21'],
  ['3eb0c6f7a0b5ed8c', '9.999999999999997e-7'],
  ['3eb0c6f7a0b5ed8d', '0.000001'],
  ['41b3de4355555553', '333333333.3333332'],
  ['41b3de4355555554', '333333333.33333325'],
  ['41b3de4355555555', '333333333.3333333'],
  ['41b3de4355555556', '333333333.3333334'],
  ['41b3de4355555557', '333333333.33333343'],
  ['becbf647612f3696', '-0.0000033333333333333333'],
  ['43143ff3c1cb0959', '1424953923781206.2'],
];

function fromBits(hex: string): number {
  const view = new DataView(new ArrayBuffer(8));
  view.setBigUint64(0, BigInt(`0x${hex}`));
  return view.getFloat64(0);
}

describe('RFC 8785 test vectors', () => {
  it('vendors all six upstream vectors', () => {
    expect(names.sort()).toEqual(['arrays', 'french', 'structures', 'unicode', 'values', 'weird']);
  });

  it.each(names)('canonicalizes %s.json byte for byte', (name) => {
    const input: unknown = JSON.parse(readFileSync(new URL(`input/${name}.json`, VECTORS), 'utf8'));
    const expected = readFileSync(new URL(`output/${name}.json`, VECTORS), 'utf8');
    expect(canonicalize(input)).toBe(expected);
  });
});

describe('RFC 8785 Appendix B number samples', () => {
  const finite = APPENDIX_B.filter((row): row is readonly [string, string] => row[1] !== null);
  const nonFinite = APPENDIX_B.filter(([, expected]) => expected === null).map(([bits]) => bits);

  it.each(finite)('serializes %s as %s', (bits, expected) => {
    expect(canonicalize(fromBits(bits))).toBe(expected);
  });

  it.each(nonFinite)('rejects non-finite %s', (bits) => {
    expect(() => canonicalize(fromBits(bits))).toThrow(CanonicalJsonError);
  });

  it('covers the whole table', () => {
    expect([finite.length, nonFinite.length]).toEqual([24, 2]);
  });
});
