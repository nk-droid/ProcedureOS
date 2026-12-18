import { sha256Canonical } from '@procedureos/contracts';
import { describe, expect, it } from 'vitest';
import { HASHED_AUDIT_COLUMNS, auditEventHash, storedAuditEventHash } from './event-hash.js';

/** T02-026: `event_hash` (S02-DR-073). */
const row = {
  id: 'aud_01JF0000000000000000000000',
  tenant_id: 'tnt_01JF0000000000000000000001',
  occurred_at: '2026-12-11T09:00:00.123Z',
  kind: 'TRANSITION',
  action: 'runs.stepCompleted',
  result: 'SUCCEEDED',
  aggregate_revision: 3,
  subject_refs: [],
  correlation_id: 'cor_01JF0000000000000000000002',
};

describe('auditEventHash', () => {
  it('hashes every column except seq, recorded_at and event_hash, absent ones as null', () => {
    const expected = Object.fromEntries(
      HASHED_AUDIT_COLUMNS.map((c) => [c, (row as Record<string, unknown>)[c] ?? null]),
    );
    expect(auditEventHash(row)).toBe(sha256Canonical(expected));
    expect(HASHED_AUDIT_COLUMNS).not.toContain('seq');
    expect(HASHED_AUDIT_COLUMNS).not.toContain('recorded_at');
    expect(HASHED_AUDIT_COLUMNS).not.toContain('event_hash');
  });

  it('changes when any hashed value changes and ignores unhashed columns', () => {
    const base = auditEventHash(row);
    expect(auditEventHash({ ...row, action: 'runs.stepFailed' })).not.toBe(base);
    expect(auditEventHash({ ...row, payload: { a: 1 } })).not.toBe(base);
    expect(auditEventHash({ ...row, seq: 9, recorded_at: 'x' } as typeof row)).toBe(base);
  });

  it('hashes operator_ref only when set, so rows written before it keep verifying', () => {
    const base = auditEventHash(row);
    expect(auditEventHash({ ...row, operator_ref: null })).toBe(base);
    expect(auditEventHash({ ...row, operator_ref: '557058:operator' })).not.toBe(base);
    expect(auditEventHash({ ...row, operator_ref: '557058:operator' })).toBe(
      sha256Canonical({
        ...Object.fromEntries(
          HASHED_AUDIT_COLUMNS.map((c) => [c, (row as Record<string, unknown>)[c] ?? null]),
        ),
        operator_ref: '557058:operator',
      }),
    );
  });

  it('verifies a row as PostgreSQL returns it', () => {
    const stored = {
      ...row,
      occurred_at: new Date(row.occurred_at),
      aggregate_revision: '3',
      seq: '42',
      recorded_at: new Date(),
      event_hash: 'ignored',
    };
    expect(storedAuditEventHash(stored)).toBe(auditEventHash(row));
  });
});
