import type { DispositionInput } from '@procedureos/contracts';
import { describe, expect, it } from 'vitest';
import { checkDisposition } from '../../src/domain/disposition/check-disposition.js';
import {
  ACCOUNTS,
  AT,
  approval,
  currentRecord,
  id,
  plusDays,
  restrictedInput,
  standardInput,
} from '../fixtures/qualification.js';

/**
 * T13-015: the ordered disposition check (design §5.6). One case per failing step and reason; the
 * code is the first failing step's, the reasons list every failing step's (S13-AC-017, -025, -026,
 * -027 at unit level).
 */
type Input = DispositionInput;
const withStatus = (input: Input, key: string, status: string): Input => ({
  ...input,
  obligations: input.obligations.map((o) =>
    o.key === key ? { ...o, status: status as Input['obligations'][number]['status'] } : o,
  ),
});
const without = (input: Input, roleKey: string): Input => ({
  ...input,
  approvals: input.approvals.filter((a) => a.roleKey !== roleKey),
});
const restricted = restrictedInput();
const standard = standardInput();
const policy = restricted.policy;

const CASES: [string, Input, string, string[]][] = [
  [
    'a disposition that cannot be decided',
    { ...restricted, requestedDisposition: 'ON_HOLD' },
    'DISPOSITION_NOT_PERMITTED',
    ['DISPOSITION_NOT_DECIDABLE', 'ROUTE_DISALLOWS_DISPOSITION'],
  ],
  [
    'a decider who gave the independent review (S13-DR-030)',
    {
      ...without(restricted, 'qualityReviewer'),
      approvals: [
        ...without(restricted, 'qualityReviewer').approvals,
        approval(9, 'qualityReviewer', ACCOUNTS.decider),
      ],
    },
    'SOD_VIOLATION',
    ['DECIDER_NOT_INDEPENDENT'],
  ],
  [
    'a moved decision revision',
    { ...restricted, expectedDecisionRevision: 1 },
    'DECISION_SUPERSEDED',
    ['DECISION_REVISION_CHANGED'],
  ],
  [
    'a moved obligation revision',
    { ...restricted, expectedObligationRevision: 4 },
    'DECISION_SUPERSEDED',
    ['DECISION_REVISION_CHANGED'],
  ],
  [
    'a different scope version than the decider saw (S10-DR-070)',
    { ...restricted, expectedScopeVersionId: id('qsc', 2) as Input['expectedScopeVersionId'] },
    'CONFLICT_STALE_REVISION',
    ['SCOPE_CHANGED'],
  ],
  ['no resolved scope', { ...restricted, scope: null }, 'SCOPE_AMBIGUOUS', ['SCOPE_MISSING']],
  [
    'an ambiguous scope',
    { ...restricted, scope: restricted.scope && { ...restricted.scope, status: 'AMBIGUOUS' } },
    'SCOPE_AMBIGUOUS',
    ['SCOPE_UNRESOLVED_DIMENSION'],
  ],
  [
    'a scope awaiting review',
    { ...restricted, scope: restricted.scope && { ...restricted.scope, review: 'PROPOSED' } },
    'SCOPE_AMBIGUOUS',
    ['SCOPE_NOT_APPROVED'],
  ],
  [
    'incomplete context',
    { ...restricted, contextState: 'INCOMPLETE' },
    'CONTEXT_INCOMPLETE',
    ['CONTEXT_INCOMPLETE'],
  ],
  ['stale context', { ...restricted, contextState: 'STALE' }, 'CONTEXT_STALE', ['CONTEXT_STALE']],
  [
    'conflicting context',
    { ...restricted, contextState: 'CONFLICT' },
    'CONTEXT_CONFLICT',
    ['CONTEXT_CONFLICT'],
  ],
  [
    'the context review route',
    { ...restricted, decision: { ...restricted.decision, route: 'CONTEXT_REVIEW' } },
    'DISPOSITION_NOT_PERMITTED',
    ['CONTEXT_REVIEW_ROUTE'],
  ],
  [
    'the hold route (non-waivable finding)',
    { ...restricted, decision: { ...restricted.decision, route: 'HOLD' } },
    'DISPOSITION_NOT_PERMITTED',
    ['NON_WAIVABLE_FINDING'],
  ],
  [
    'an unknown route (fail closed)',
    { ...restricted, decision: { ...restricted.decision, route: 'FAST_TRACK' } },
    'DISPOSITION_NOT_PERMITTED',
    ['UNKNOWN_ROUTE'],
  ],
  [
    'a restricted disposition on the standard route',
    { ...standard, requestedDisposition: 'QUALIFIED_WITH_RESTRICTIONS' },
    'DISPOSITION_NOT_PERMITTED',
    [
      'ROUTE_DISALLOWS_DISPOSITION',
      'COMPLIANCE_REVIEW_MISSING',
      'CONTAINMENT_NOT_EVIDENCED',
      'INDEPENDENT_REVIEW_MISSING',
      'RESTRICTED_DISPOSITION_APPROVAL_MISSING',
      'QUALITY_OWNER_UNRESOLVED',
      'CONDITION_OBLIGATION_MISSING',
      'CONDITION_CASE_MISSING',
    ],
  ],
  [
    'an unrestricted disposition on the enhanced route (S13-AC-025)',
    { ...restricted, requestedDisposition: 'QUALIFIED' },
    'DISPOSITION_NOT_PERMITTED',
    ['ROUTE_DISALLOWS_DISPOSITION', 'VALIDITY_UNBOUNDED'],
  ],
  [
    'an active hold',
    { ...restricted, activeHoldIds: ['hld_01JF0000000000000000000001'] },
    'HOLD_ACTIVE',
    ['HOLD_ACTIVE'],
  ],
  [
    'unverified containment (SEQ-07)',
    withStatus(restricted, 'containment', 'ACTIVE'),
    'OBLIGATION_UNSATISFIED',
    ['EXECUTION_GATE_UNSATISFIED', 'CONTAINMENT_NOT_EVIDENCED'],
  ],
  [
    'a prerequisite the runtime reports missing',
    {
      ...restricted,
      prerequisites: { satisfied: false, missingObligationKeys: ['financeApproval'] },
    },
    'OBLIGATION_UNSATISFIED',
    ['EXECUTION_GATE_UNSATISFIED'],
  ],
  [
    'containment satisfied by a waiver (E12)',
    withStatus(restricted, 'containment', 'WAIVED'),
    'DISPOSITION_NOT_PERMITTED',
    ['CONTAINMENT_WAIVED_NOT_ALLOWED'],
  ],
  [
    'no independent quality review',
    without(restricted, 'qualityReviewer'),
    'DISPOSITION_NOT_PERMITTED',
    ['INDEPENDENT_REVIEW_MISSING'],
  ],
  [
    'no compliance review',
    without(restricted, 'complianceReviewer'),
    'DISPOSITION_NOT_PERMITTED',
    ['COMPLIANCE_REVIEW_MISSING'],
  ],
  [
    'no restricted-disposition approval',
    without(restricted, 'controlOwner'),
    'DISPOSITION_NOT_PERMITTED',
    ['RESTRICTED_DISPOSITION_APPROVAL_MISSING'],
  ],
  [
    'no named quality owner',
    { ...restricted, namedQualityOwner: null },
    'DISPOSITION_NOT_PERMITTED',
    ['QUALITY_OWNER_UNRESOLVED'],
  ],
  [
    'a quality owner without the policy role',
    { ...restricted, namedQualityOwner: { accountId: ACCOUNTS.qualityOwner, holdsRole: false } },
    'DISPOSITION_NOT_PERMITTED',
    ['QUALITY_OWNER_UNRESOLVED'],
  ],
  [
    'no condition obligation on the run',
    {
      ...restricted,
      obligations: restricted.obligations.filter((o) => o.key !== 'effectivenessFollowUp'),
    },
    'DISPOSITION_NOT_PERMITTED',
    ['CONDITION_OBLIGATION_MISSING'],
  ],
  [
    'no linked case for the follow-up',
    { ...restricted, conditionFollowUps: [] },
    'DISPOSITION_NOT_PERMITTED',
    ['CONDITION_CASE_MISSING'],
  ],
  [
    'a follow-up due after the record ends',
    {
      ...restricted,
      conditionFollowUps: [
        {
          obligationKey: 'effectivenessFollowUp',
          capaLinkId: id('cap', 1),
          jiraIssueId: null,
          dueAt: plusDays(AT, 8),
        },
      ],
    },
    'DISPOSITION_NOT_PERMITTED',
    ['CONDITION_DUE_INVALID'],
  ],
  [
    'a requested validity beyond the policy maximum (E13)',
    { ...restricted, requestedValidUntil: plusDays(AT, 8) },
    'DISPOSITION_NOT_PERMITTED',
    ['VALIDITY_EXCEEDS_POLICY'],
  ],
  [
    'a restricted disposition without a restriction policy',
    { ...restricted, policy: { ...policy, restrictionPolicy: null } },
    'DISPOSITION_NOT_PERMITTED',
    ['POLICY_MISSING'],
  ],
  [
    'an unrestricted disposition without any bound',
    { ...standard, evidenceExpiry: null },
    'DISPOSITION_NOT_PERMITTED',
    ['VALIDITY_UNBOUNDED'],
  ],
  [
    'an overlapping effective record (S13-DR-039)',
    { ...restricted, current: currentRecord() as Input['current'] },
    'CONFLICT_STALE_REVISION',
    ['CONFLICTING_EFFECTIVE_DISPOSITION'],
  ],
  [
    'external authority (R2)',
    {
      ...restricted,
      policy: { ...policy, authority: { ...policy.authority, mode: 'EXTERNAL_SYSTEM' } },
    },
    'ADAPTER_CAPABILITY_INSUFFICIENT',
    ['EXTERNAL_AUTHORITY_NOT_SUPPORTED'],
  ],
];

describe('checkDisposition', () => {
  it.each(CASES)('rejects %s', (_name, input, code, reasons) => {
    const outcome = checkDisposition(input);
    expect(outcome.permitted).toBe(false);
    if (outcome.permitted) return;
    expect(outcome.code).toBe(code);
    expect(outcome.reasons).toEqual(reasons);
  });

  it('names the missing prerequisite obligations, sorted (SEQ-07)', () => {
    const input = {
      ...withStatus(withStatus(restricted, 'containment', 'ACTIVE'), 'complianceReview', 'ACTIVE'),
      prerequisites: {
        satisfied: false,
        missingObligationKeys: ['containment', 'financeApproval'],
      },
    };
    const outcome = checkDisposition(input);
    expect(outcome).toMatchObject({
      permitted: false,
      code: 'OBLIGATION_UNSATISFIED',
      missingObligationKeys: ['complianceReview', 'containment', 'financeApproval'],
    });
  });

  it('reports the first failing step and every reason, in order', () => {
    const input = {
      ...withStatus(restricted, 'containment', 'ACTIVE'),
      activeHoldIds: ['hld_01JF0000000000000000000001'],
      contextState: 'STALE' as const,
    };
    expect(checkDisposition(input)).toEqual({
      permitted: false,
      code: 'CONTEXT_STALE',
      reasons: [
        'CONTEXT_STALE',
        'HOLD_ACTIVE',
        'EXECUTION_GATE_UNSATISFIED',
        'CONTAINMENT_NOT_EVIDENCED',
      ],
      missingObligationKeys: ['containment'],
    });
  });

  it('follows the runtime rejection precedence (S10-DR-064)', () => {
    let input: Input = withStatus(restricted, 'containment', 'ACTIVE');
    const steps: [Partial<Input>, string][] = [
      [{ activeHoldIds: ['hld_01JF0000000000000000000001'] }, 'HOLD_ACTIVE'],
      [{ contextState: 'INCOMPLETE' }, 'CONTEXT_INCOMPLETE'],
      [
        { expectedScopeVersionId: id('qsc', 2) as Input['expectedScopeVersionId'] },
        'CONFLICT_STALE_REVISION',
      ],
      [{ expectedDecisionRevision: 1 }, 'DECISION_SUPERSEDED'],
      [
        {
          approvals: [...input.approvals, approval(9, 'qualityReviewer', ACCOUNTS.decider)],
        },
        'SOD_VIOLATION',
      ],
    ];
    expect(checkDisposition(input)).toMatchObject({ code: 'OBLIGATION_UNSATISFIED' });
    for (const [patch, code] of steps) {
      input = { ...input, ...patch };
      expect(checkDisposition(input)).toMatchObject({ code });
    }
  });

  it('permits F-NORMAL: unrestricted, bounded by evidence, no restrictions', () => {
    expect(checkDisposition(standard)).toEqual({
      permitted: true,
      reasons: [],
      derived: {
        disposition: 'QUALIFIED',
        effectiveFrom: AT,
        validUntil: plusDays(AT, 365),
        restrictions: [],
        supersede: null,
      },
    });
  });

  it('permits F-ADVERSE: restricted, seven days, four restrictions', () => {
    const outcome = checkDisposition(restricted);
    expect(outcome).toMatchObject({
      permitted: true,
      derived: { disposition: 'QUALIFIED_WITH_RESTRICTIONS', validUntil: plusDays(AT, 7) },
    });
  });

  it('supersedes the current record the decider names', () => {
    const current = currentRecord() as Input['current'];
    const outcome = checkDisposition({
      ...restricted,
      current,
      supersedesRecordId: current?.recordId ?? null,
    });
    expect(outcome).toMatchObject({
      permitted: true,
      derived: {
        supersede: { recordId: current?.recordId, expectedRevision: 1, effectiveUntil: AT },
      },
    });
  });

  it('never lets a sandbox decision conflict with a live record', () => {
    const outcome = checkDisposition({
      ...restricted,
      sandbox: true,
      current: currentRecord() as Input['current'],
    });
    expect(outcome).toMatchObject({ permitted: true, derived: { supersede: null } });
  });
});
