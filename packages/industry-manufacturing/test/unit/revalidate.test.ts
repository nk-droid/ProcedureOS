import type { DispositionRequest } from '@procedureos/contracts';
import { describe, expect, it } from 'vitest';
import { revalidate } from '../../src/domain/gateway/revalidate.js';
import { RECORD_ID, requestFor, storedFor } from '../fixtures/gateway.js';
import { AT, id, plusDays, restrictedInput, standardInput } from '../fixtures/qualification.js';

/** T13-016: `QualificationGateway` semantics over a record written in the same transaction. */
const codes = (check: { reasons: readonly { code: string }[] }) => check.reasons.map((r) => r.code);

describe('revalidate', () => {
  it('allows the restricted record and hands the condition over to the runtime', () => {
    const stored = storedFor(restrictedInput());
    const check = revalidate(stored, requestFor(stored));
    expect(check).toEqual({
      allowed: true,
      reasons: [],
      qualificationRecordId: RECORD_ID,
      disposition: 'QUALIFIED_WITH_RESTRICTIONS',
      authorityMode: 'INTERNAL_RECORD',
      externalApplication: { required: false, status: 'NOT_APPLICABLE' },
      validFrom: AT,
      validUntil: plusDays(AT, 7),
      restrictionCount: 4,
      conditionHandoffs: [
        {
          obligationKey: 'effectivenessFollowUp',
          linkedCaseRef: id('cap', 1),
          ownerRef: 'user:557058:control-owner',
          dueAt: plusDays(AT, 7),
          breachPolicyRef: 'ON_HOLD',
        },
      ],
    });
  });

  it('allows the unrestricted record with no hand-offs', () => {
    const stored = storedFor(standardInput());
    expect(revalidate(stored, requestFor(stored))).toMatchObject({
      allowed: true,
      disposition: 'QUALIFIED',
      restrictionCount: 0,
      conditionHandoffs: [],
    });
  });

  it.each([
    ['no record', null, {}, 'DISPOSITION_NOT_PERMITTED', ['RECORD_NOT_OPEN']],
    [
      'another disposition',
      'stored',
      { requestedDisposition: 'REVOKED' },
      'DISPOSITION_NOT_PERMITTED',
      ['DISPOSITION_MISMATCH'],
    ],
    [
      'a moved decision revision',
      'stored',
      { decisionRevision: 3 },
      'CONFLICT_STALE_REVISION',
      ['DECISION_REVISION_CHANGED'],
    ],
    [
      'another scope hash',
      'stored',
      { scopeHash: `sha256:${'f'.repeat(64)}` },
      'CONFLICT_STALE_REVISION',
      ['SCOPE_CHANGED'],
    ],
    [
      'a route that no longer permits it',
      'stored',
      { route: 'STANDARD', permittedDispositions: ['QUALIFIED'] },
      'DISPOSITION_NOT_PERMITTED',
      ['ROUTE_DISALLOWS_DISPOSITION'],
    ],
    [
      'an active hold',
      'stored',
      { holdsChecked: { at: AT, activeHoldIds: ['hld_01JF0000000000000000000001'] } },
      'DISPOSITION_NOT_PERMITTED',
      ['HOLD_ACTIVE'],
    ],
  ] as const)('denies %s', (_name, which, overrides, code, reasons) => {
    const stored = storedFor(restrictedInput());
    const request = requestFor(stored, overrides as Partial<DispositionRequest>);
    const check = revalidate(which === null ? null : stored, request);
    expect(check).toMatchObject({
      allowed: false,
      code,
      restrictionCount: 0,
      conditionHandoffs: [],
    });
    expect(codes(check)).toEqual(reasons);
  });

  it('denies a record that is no longer current or whose derivation changed', () => {
    const stored = storedFor(restrictedInput());
    const notCurrent = { ...stored, record: { ...stored.record, isCurrent: false } };
    expect(revalidate(notCurrent, requestFor(notCurrent))).toMatchObject({
      code: 'CONFLICT_STALE_REVISION',
    });
    const changed = { ...stored, record: { ...stored.record, restrictionCount: 3 } };
    expect(codes(revalidate(changed, requestFor(changed)))).toEqual(['DERIVATION_CHANGED']);
  });

  it('answers SCOPE_AMBIGUOUS for a decision without a resolved scope', () => {
    const stored = storedFor(restrictedInput({ scope: null }));
    expect(revalidate(stored, requestFor(stored))).toMatchObject({
      allowed: false,
      code: 'SCOPE_AMBIGUOUS',
    });
  });

  it('marks an external decision as needing application', () => {
    const base = restrictedInput();
    const input = restrictedInput({
      policy: { ...base.policy, authority: { ...base.policy.authority, mode: 'EXTERNAL_SYSTEM' } },
    });
    const stored = storedFor(input);
    expect(revalidate(stored, requestFor(stored))).toMatchObject({
      allowed: false,
      code: 'ADAPTER_CAPABILITY_INSUFFICIENT',
      authorityMode: 'EXTERNAL_SYSTEM',
      externalApplication: { required: true, status: 'PENDING' },
    });
  });
});
