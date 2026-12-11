import { SHA256_PATTERN, sha256Canonical } from '@procedureos/contracts';
import type { ExpectedRevision } from '@procedureos/contracts';
import { describe, expect, it } from 'vitest';
import { requestHash } from './request-hash.js';

const A: ExpectedRevision = {
  aggregate: 'procedure',
  id: 'prc_01JF0000000000000000000001',
  revision: 3,
};
const B: ExpectedRevision = { aggregate: 'run', id: 'run_01JF0000000000000000000002', revision: 1 };
const BASE = { command: 'publishProcedure', schemaVersion: '1', payload: { a: 1, b: [true] } };

describe('requestHash (S02-DR-041)', () => {
  it('hashes the canonical form with expected sorted by (aggregate, id)', () => {
    const hash = requestHash({ ...BASE, expected: [B, A] });
    expect(hash).toMatch(SHA256_PATTERN);
    expect(hash).toBe(
      sha256Canonical({
        command: 'publishProcedure',
        schemaVersion: '1',
        expected: [A, B],
        payload: { a: 1, b: [true] },
      }),
    );
  });

  it('ignores expected order and payload key order', () => {
    expect(requestHash({ ...BASE, expected: [A, B] })).toBe(
      requestHash({ ...BASE, expected: [B, A], payload: { b: [true], a: 1 } }),
    );
  });

  it('treats a missing expected like an empty one', () => {
    expect(requestHash(BASE)).toBe(requestHash({ ...BASE, expected: [] }));
  });

  it('changes with the command, payload or an expected revision', () => {
    const hash = requestHash({ ...BASE, expected: [A] });
    expect(requestHash({ ...BASE, command: 'retireProcedure', expected: [A] })).not.toBe(hash);
    expect(requestHash({ ...BASE, payload: { a: 2, b: [true] }, expected: [A] })).not.toBe(hash);
    expect(requestHash({ ...BASE, expected: [{ ...A, revision: 4 }] })).not.toBe(hash);
  });
});
