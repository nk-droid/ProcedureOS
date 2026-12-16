import type { Instant } from '@procedureos/contracts';
import { describe, expect, it } from 'vitest';
import { deriveValidity } from '../../src/domain/disposition/derive-validity.js';
import { AT, plusDays } from '../fixtures/qualification.js';

/** T13-014: validity derivation (S13-DR-037/038, D-22). */
const base = {
  at: AT,
  maximumValidityDays: 7,
  evidenceExpiry: null,
  requestedValidUntil: null,
  openEnded: false,
};

describe('deriveValidity', () => {
  it('takes effect at the trusted time and ends at the policy maximum', () => {
    expect(deriveValidity(base)).toEqual({
      ok: true,
      effectiveFrom: AT,
      validUntil: plusDays(AT, 7),
      boundBy: 'POLICY_MAXIMUM',
    });
  });

  it('is bounded by evidence that expires before the maximum', () => {
    expect(deriveValidity({ ...base, evidenceExpiry: plusDays(AT, 2) })).toMatchObject({
      validUntil: plusDays(AT, 2),
      boundBy: 'EVIDENCE_EXPIRY',
    });
  });

  it('accepts an earlier requested end and refuses a later one (E13)', () => {
    expect(deriveValidity({ ...base, requestedValidUntil: plusDays(AT, 3) })).toMatchObject({
      validUntil: plusDays(AT, 3),
      boundBy: 'REQUESTED',
    });
    expect(deriveValidity({ ...base, requestedValidUntil: plusDays(AT, 8) })).toEqual({
      ok: false,
      reason: 'VALIDITY_EXCEEDS_POLICY',
    });
  });

  it('refuses an end at or before the decision and evidence that has expired', () => {
    expect(deriveValidity({ ...base, requestedValidUntil: AT })).toEqual({
      ok: false,
      reason: 'VALIDITY_INVALID',
    });
    expect(deriveValidity({ ...base, evidenceExpiry: plusDays(AT, -1) })).toEqual({
      ok: false,
      reason: 'VALIDITY_INVALID',
    });
  });

  it('refuses an unbounded record unless the policy is open-ended', () => {
    const unbounded = { ...base, maximumValidityDays: null };
    expect(deriveValidity(unbounded)).toEqual({ ok: false, reason: 'VALIDITY_UNBOUNDED' });
    expect(deriveValidity({ ...unbounded, openEnded: true })).toMatchObject({
      ok: true,
      validUntil: null,
      boundBy: 'NONE',
    });
  });

  it('counts days in UTC, so a daylight-saving change never alters the window', () => {
    // Europe and the US change clocks between these instants.
    const at = '2027-03-26T12:00:00.000Z' as Instant;
    expect(deriveValidity({ ...base, at })).toMatchObject({
      validUntil: '2027-04-02T12:00:00.000Z',
    });
  });
});
