import { describe, expect, it } from 'vitest';
import { CanonicalJsonError } from './canonical-json.js';
import { SHA256_PATTERN, parseSha256, sha256Canonical, sha256Of } from './hash.js';

const EMPTY = 'sha256:e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855';
const ABC = 'sha256:ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad';
/** `printf '{"a":2,"b":[1,"é"]}' | shasum -a 256` */
const SAMPLE = 'sha256:a6cc6baee48ea4edaa8ed947985e5e216f8a5d744147fe2f33afe589940a2570';

describe('sha256Of', () => {
  it('matches FIPS 180-2 digests for strings and bytes', () => {
    expect(sha256Of('')).toBe(EMPTY);
    expect(sha256Of('abc')).toBe(ABC);
    expect(sha256Of(new Uint8Array([0x61, 0x62, 0x63]))).toBe(ABC);
  });
});

describe('sha256Canonical', () => {
  it('hashes the UTF-8 canonical form', () => {
    expect(sha256Canonical({ b: [1, 'é'], a: 2 })).toBe(SAMPLE);
  });

  it('is independent of key order', () => {
    expect(sha256Canonical({ x: 1, y: { q: true, p: null } })).toBe(
      sha256Canonical({ y: { p: null, q: true }, x: 1 }),
    );
  });

  it('produces sha256:<64 lowercase hex>', () => {
    expect(sha256Canonical([1, 2, 3])).toMatch(SHA256_PATTERN);
  });

  it('refuses values that are not canonical JSON', () => {
    expect(() => sha256Canonical({ at: new Date(0) })).toThrow(CanonicalJsonError);
  });
});

describe('parseSha256', () => {
  it('accepts the canonical format only', () => {
    expect(parseSha256(ABC)).toEqual({ ok: true, value: ABC });
    expect(parseSha256(ABC.toUpperCase()).ok).toBe(false);
    expect(parseSha256(ABC.slice(0, -1)).ok).toBe(false);
    expect(parseSha256(ABC.replace('sha256:', 'sha1:')).ok).toBe(false);
  });
});
