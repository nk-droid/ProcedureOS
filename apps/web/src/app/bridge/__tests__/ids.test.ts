import { IDEMPOTENCY_KEY_PATTERN, ULID_PATTERN, isCorrelationId } from '@procedureos/contracts';
import { describe, expect, it } from 'vitest';
import { CORRELATION_HEADER, newCorrelationId, newIntentKey } from '../correlation.js';
import { INTENT_KEY_PATTERN } from '../posClient.js';
import { ulid } from '../ulid.js';
import type { UlidSource } from '../ulid.js';

const fixed = (now: number, byte = 0): UlidSource => ({
  now: () => now,
  random: (bytes) => {
    bytes.fill(byte);
  },
});

describe('ulid', () => {
  it('produces canonical 26-character Crockford ULIDs', () => {
    for (let i = 0; i < 200; i += 1) expect(ulid()).toMatch(ULID_PATTERN);
  });

  it('encodes the millisecond time in the first 10 characters', () => {
    expect(ulid(fixed(0))).toBe('0'.repeat(26));
    expect(ulid(fixed(1_765_000_000_000, 31))).toMatch(/^[0-7][0-9A-HJKMNP-TV-Z]{9}Z{16}$/);
    expect(ulid(fixed(2 ** 48 - 1)).slice(0, 10)).toBe('7ZZZZZZZZZ');
    expect(ulid(fixed(1)) < ulid(fixed(2))).toBe(true);
  });

  it('rejects times outside 48 bits', () => {
    expect(() => ulid(fixed(2 ** 48))).toThrow(RangeError);
    expect(() => ulid(fixed(-1))).toThrow(RangeError);
  });
});

describe('correlation and intent keys', () => {
  it('proposes cor_ IDs the control plane adopts (PA-17-06)', () => {
    expect(CORRELATION_HEADER).toBe('x-pos-correlation-id');
    for (let i = 0; i < 50; i += 1) expect(isCorrelationId(newCorrelationId())).toBe(true);
  });

  it('makes intent keys valid idempotency keys', () => {
    expect(INTENT_KEY_PATTERN.source).toBe(IDEMPOTENCY_KEY_PATTERN.source);
    expect(newIntentKey()).toMatch(IDEMPOTENCY_KEY_PATTERN);
    expect(newIntentKey()).not.toBe(newIntentKey());
  });
});
