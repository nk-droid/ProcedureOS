import { INTERNAL_RECORD_BOUNDARY_LABEL } from '@procedureos/contracts';
import { describe, expect, it } from 'vitest';
import { durationMillis, readProcedurePolicy } from '../../src/domain/disposition/policy-model.js';
import { PROCEDURE_VERSION_ID, referenceIR, referencePolicy } from '../fixtures/qualification.js';

/** T13-014: the qualification policy read from the pinned IR (S13-DR-088). */
type IR = Record<string, unknown>;
const read = (ir: IR) => readProcedurePolicy(ir, PROCEDURE_VERSION_ID);
const withPolicy = (patch: Record<string, unknown>): IR => {
  const ir = referenceIR();
  return { ...ir, restrictionPolicy: { ...(ir['restrictionPolicy'] as object), ...patch } };
};
const withObligation = (key: string, patch: Record<string, unknown>): IR => {
  const ir = referenceIR();
  const obligations = (ir['obligations'] as Record<string, unknown>[]).map((o) =>
    o['id'] === key ? { ...o, ...patch } : o,
  );
  return { ...ir, obligations };
};

describe('readProcedurePolicy', () => {
  it('reads the reference procedure: restricted route, condition, owner role, authority', () => {
    const policy = referencePolicy();
    expect(policy.restrictionPolicyRef).toBe('restriction-policy@1.0.0');
    expect(policy.restrictionPolicy?.maximumValidityDays).toBe(7);
    expect(policy.restrictedRoute).toEqual([
      {
        obligationKey: 'complianceReview',
        role: 'COMPLIANCE_REVIEW',
        approvalRoleKey: 'complianceReviewer',
      },
      { obligationKey: 'containment', role: 'CONTAINMENT', approvalRoleKey: null },
      {
        obligationKey: 'independentQuality',
        role: 'INDEPENDENT_REVIEW',
        approvalRoleKey: 'qualityReviewer',
      },
      {
        obligationKey: 'restrictedDisposition',
        role: 'RESTRICTED_DISPOSITION_APPROVAL',
        approvalRoleKey: 'controlOwner',
      },
    ]);
    expect(policy.conditions).toEqual([
      {
        obligationKey: 'effectivenessFollowUp',
        lifecycle: 'QUALIFICATION_CONDITION',
        ownerRoleKey: 'controlOwner',
        dueWithin: 'P7D',
        breachPolicy: 'ON_HOLD',
        restrictionKind: 'EFFECTIVENESS_FOLLOW_UP',
        verificationContractRef: 'evidence:capa-effectiveness@1.0.0',
      },
    ]);
    expect(policy.namedQualityOwnerRole).toEqual({
      roleKey: 'qualityReviewer',
      mappingKey: 'role-mapping:supplier-quality',
    });
    expect(policy.independentReviewerRoleKeys).toEqual(['qualityReviewer']);
    expect(policy.authority).toMatchObject({
      schema: 'authority-binding@1',
      mode: 'INTERNAL_RECORD',
      externalEffectClaim: 'NONE',
      consumingProcess: null,
      procedureVersionId: PROCEDURE_VERSION_ID,
      boundaryLabel: INTERNAL_RECORD_BOUNDARY_LABEL,
    });
  });

  it('ignores IR sections it does not read', () => {
    expect(read({ ...referenceIR(), nodes: [], irVersion: '1.0.0' }).ok).toBe(true);
  });

  it('fails closed without a decision authority', () => {
    expect(read({ ...referenceIR(), decisionAuthority: null })).toEqual({
      ok: false,
      reasons: ['POLICY_MISSING'],
      paths: ['/decisionAuthority'],
    });
  });

  it.each([
    ['an unknown policy field', withPolicy({ extendable: true }), '/restrictionPolicy'],
    [
      'a separately authorized effective time',
      withPolicy({ sampleEffectiveFrom: 'separately_authorized_effective_time' }),
      '/restrictionPolicy/sampleEffectiveFrom',
    ],
    [
      'an unknown permitted use',
      withPolicy({ permittedUse: 'anything_goes' }),
      '/restrictionPolicy/permittedUse',
    ],
    [
      'an unknown breach policy',
      withObligation('effectivenessFollowUp', { breachPolicy: 'IGNORE' }),
      '/obligations/effectivenessFollowUp/breachPolicy',
    ],
    [
      'a due period in months',
      withObligation('effectivenessFollowUp', { dueWithin: 'P1M' }),
      '/obligations/effectivenessFollowUp/dueWithin',
    ],
    ['a malformed obligation list', { ...referenceIR(), obligations: [{}] }, '/obligations/0/id'],
  ])('reports %s as unsupported', (_name, ir, path) => {
    const result = read(ir);
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.reasons).toEqual(['POLICY_UNSUPPORTED']);
    expect(result.paths).toContain(path);
  });

  it('maps declared breach policies and defaults to hold and requalify', () => {
    const breach = (value: string | null) => {
      const result = read(withObligation('effectivenessFollowUp', { breachPolicy: value }));
      return result.ok ? result.policy.conditions[0]?.breachPolicy : undefined;
    };
    expect(breach('OPEN_REQUALIFICATION')).toBe('REQUALIFY');
    expect(breach('NOTIFY_OWNER')).toBe('NOTIFY_ONLY');
    expect(breach(null)).toBe('ON_HOLD_AND_REQUALIFY');
  });

  it('reads a procedure without a restricted route as unrestricted only', () => {
    const ir = referenceIR();
    const result = read({ ...ir, restrictionPolicy: null, decisionRules: null });
    expect(result.ok && result.policy).toMatchObject({
      restrictionPolicy: null,
      restrictionPolicyRef: null,
      restrictedRoute: [],
      conditions: [],
    });
  });
});

describe('durationMillis', () => {
  it.each([
    ['P7D', 7 * 86_400_000],
    ['P1W', 7 * 86_400_000],
    ['PT36H', 36 * 3_600_000],
    ['P1DT1H1M1S', 90_061_000],
    ['P1M', null],
    ['P1Y', null],
    ['P', null],
    ['PT', null],
  ])('%s → %s', (value, expected) => {
    expect(durationMillis(value)).toBe(expected);
  });
});
