import type { CurrentRecordView, Instant } from '@procedureos/contracts';
import { describe, expect, it } from 'vitest';
import { resolveConflict } from '../../src/domain/disposition/conflicts.js';
import type { ConflictInput } from '../../src/domain/disposition/conflicts.js';
import { AT, currentRecord, id, plusDays } from '../fixtures/qualification.js';

/** T13-015/T13-017: overlap and supersession rules (S13-DR-039, -045, -051). */
const current = (overrides: Record<string, unknown> = {}) =>
  currentRecord(overrides) as CurrentRecordView;
const input = (overrides: Partial<ConflictInput> = {}): ConflictInput => ({
  current: current(),
  supersedesRecordId: null,
  decisionId: id('dec', 1),
  decisionRevision: 2,
  authorityMode: 'INTERNAL_RECORD',
  sandbox: false,
  effectiveFrom: AT,
  validUntil: plusDays(AT, 7),
  ...overrides,
});
const RECORD = id('qlr', 9);

describe('resolveConflict', () => {
  it('needs nothing when the scope has no current record', () => {
    expect(resolveConflict(input({ current: null }))).toEqual({ ok: true, supersede: null });
  });

  it('refuses an overlapping effective record the decider did not name', () => {
    expect(resolveConflict(input())).toEqual({
      ok: false,
      reasons: ['CONFLICTING_EFFECTIVE_DISPOSITION'],
    });
  });

  it('ends the named current record when the new one takes effect', () => {
    expect(resolveConflict(input({ supersedesRecordId: RECORD }))).toEqual({
      ok: true,
      supersede: { recordId: RECORD, expectedRevision: 1, effectiveUntil: AT },
    });
  });

  it('replaces an expired record at its own end', () => {
    const expired = current({ effectiveFrom: plusDays(AT, -10), validUntil: plusDays(AT, -3) });
    expect(resolveConflict(input({ current: expired }))).toEqual({
      ok: true,
      supersede: { recordId: RECORD, expectedRevision: 1, effectiveUntil: plusDays(AT, -3) },
    });
  });

  it('replaces a revoked record at the new decision time', () => {
    const revoked = current({ disposition: 'REVOKED' });
    expect(resolveConflict(input({ current: revoked }))).toMatchObject({
      ok: true,
      supersede: { effectiveUntil: AT },
    });
  });

  it('refuses to record the same decision revision twice (S13-DR-045)', () => {
    const same = current({ decisionId: id('dec', 1), decisionRevision: 2 });
    expect(resolveConflict(input({ current: same, supersedesRecordId: RECORD }))).toEqual({
      ok: false,
      reasons: ['DECISION_ALREADY_RECORDED'],
    });
  });

  it('refuses a supersession target that is not the current record', () => {
    expect(resolveConflict(input({ supersedesRecordId: id('qlr', 8) }))).toEqual({
      ok: false,
      reasons: ['SUPERSESSION_TARGET_MISMATCH'],
    });
    expect(resolveConflict(input({ current: null, supersedesRecordId: RECORD }))).toEqual({
      ok: false,
      reasons: ['SUPERSESSION_TARGET_MISMATCH'],
    });
  });

  it('ignores records of the other world or authority mode', () => {
    expect(resolveConflict(input({ sandbox: true }))).toEqual({ ok: true, supersede: null });
    expect(resolveConflict(input({ authorityMode: 'EXTERNAL_SYSTEM' }))).toEqual({
      ok: true,
      supersede: null,
    });
  });

  it('refuses to end a record before it began', () => {
    const future = current({ effectiveFrom: plusDays(AT, 1), validUntil: plusDays(AT, 8) });
    expect(resolveConflict(input({ current: future, supersedesRecordId: RECORD }))).toEqual({
      ok: false,
      reasons: ['CONFLICTING_EFFECTIVE_DISPOSITION'],
    });
  });

  it('treats an open-ended record as overlapping', () => {
    const open = current({ disposition: 'QUALIFIED', validUntil: null });
    const result = resolveConflict(input({ current: open, validUntil: null as Instant | null }));
    expect(result.ok).toBe(false);
  });
});
