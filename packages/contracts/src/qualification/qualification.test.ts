import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import {
  DecisionBasisV1,
  DispositionInput,
  QUALIFICATION_COMMANDS,
  QUALIFICATION_EVENTS,
  QUALIFICATION_REASON_CODES,
  QualificationDecisionRecorded,
  QualificationProcedurePolicy,
  RecordQualificationDecisionPayload,
  RecordQualificationDecisionResult,
  RestrictionParameters,
  RestrictionPolicyV1,
  qualificationReasonMessageKey,
} from './index.js';

/** T13-001: every S13 contract round-trips its fixture and rejects unknown request fields. */

const id = (prefix: string, n: number) => `${prefix}_01KCN${String(n).padStart(21, '0')}`;
const AT = '2026-12-16T10:00:00.000Z';
const SHA = `sha256:${'a'.repeat(64)}`;

const policy = {
  version: '1.0.0',
  permittedUse: 'pilot_supply_only',
  requireReceivingInspection: true,
  requireNamedQualityOwner: true,
  maximumValidityDays: 7,
  timeBasis: 'authorized_disposition_effective_from',
  sampleEffectiveFrom: 'trusted_final_decision_time',
  renewal: 'explicit_authorized_new_disposition_only',
  unresolvedFindingsRemainVisible: true,
  effectivenessFollowUp: {
    lifecycle: 'qualification_condition',
    attachedTo: 'current_qualification_and_linked_capa_case',
    owner: 'controlOwner',
    linkedCaseRequiredBeforeCompletion: true,
    verificationRequiredForUnrestrictedUpgrade: true,
  },
};

const procedurePolicy = {
  schema: 'qualification-procedure-policy@1',
  procedureVersionId: id('pv', 1),
  restrictionPolicyRef: 'restriction-policy@1.0.0',
  restrictionPolicy: policy,
  authority: {
    schema: 'authority-binding@1',
    mode: 'INTERNAL_RECORD',
    actionRef: 'action:qualification.recordScopedDecision@1.0.0',
    actionHash: SHA,
    requires: ['CURRENT_SCOPE_AND_DECISION_REVISION'],
    externalEffectClaim: 'NONE',
    externalAdapterRef: null,
    consumingProcess: null,
    procedureVersionId: id('pv', 1),
    boundaryLabel: 'Internal ProcedureOS decision record — no external system was changed',
  },
  restrictedRoute: [{ obligationKey: 'containment', role: 'CONTAINMENT', approvalRoleKey: null }],
  conditions: [
    {
      obligationKey: 'effectivenessFollowUp',
      lifecycle: 'QUALIFICATION_CONDITION',
      ownerRoleKey: 'controlOwner',
      dueWithin: 'P7D',
      breachPolicy: 'ON_HOLD_AND_REQUALIFY',
      restrictionKind: 'EFFECTIVENESS_FOLLOW_UP',
      verificationContractRef: 'evidence:capa-effectiveness@1.0.0',
    },
  ],
  namedQualityOwnerRole: { roleKey: 'qualityReviewer', mappingKey: 'supplier-quality' },
  independentReviewerRoleKeys: ['qualityReviewer'],
};

const input = {
  schema: 'qualification-disposition-input@1',
  policy: procedurePolicy,
  requestedDisposition: 'QUALIFIED_WITH_RESTRICTIONS',
  requestedValidUntil: null,
  expectedDecisionRevision: 2,
  expectedObligationRevision: 3,
  expectedScopeVersionId: id('qsc', 1),
  decision: {
    runId: id('run', 1),
    decisionId: id('dec', 1),
    decisionRevision: 2,
    obligationRevision: 3,
    route: 'ENHANCED',
    permittedDispositions: ['QUALIFIED_WITH_RESTRICTIONS'],
    matchedRuleIds: ['applicableQualityRisk'],
  },
  contextState: 'COMPLETE',
  scope: {
    scopeVersionId: id('qsc', 1),
    scopeHash: SHA,
    identityKey: SHA,
    status: 'RESOLVED',
    review: 'AUTO_RESOLVED',
  },
  activeHoldIds: [],
  prerequisites: { satisfied: true, missingObligationKeys: [] },
  obligations: [
    {
      obligationId: id('obl', 1),
      key: 'containment',
      lifecycle: 'EXECUTION_GATE',
      status: 'SATISFIED',
    },
  ],
  approvals: [
    {
      approvalId: id('apr', 1),
      roleKey: 'qualityReviewer',
      approverAccountId: 'acc-q',
      decidedAt: AT,
    },
  ],
  namedQualityOwner: { accountId: 'acc-owner', holdsRole: true },
  restrictionInputs: { receivingInspectionPlanRef: null },
  conditionFollowUps: [
    {
      obligationKey: 'effectivenessFollowUp',
      capaLinkId: id('cap', 1),
      jiraIssueId: null,
      dueAt: null,
    },
  ],
  findingKeys: ['jira:issue:10204'],
  evidenceExpiry: null,
  supersedesRecordId: null,
  current: null,
  decider: { accountId: 'acc-decider' },
  sandbox: false,
  at: AT,
};

const payload = {
  runId: id('run', 1),
  stepId: id('stp', 1),
  scopeVersionId: id('qsc', 1),
  expectedDecisionRevision: 2,
  expectedObligationRevision: 3,
  requestedDisposition: 'QUALIFIED_WITH_RESTRICTIONS',
  restrictionInputs: { namedQualityOwnerAccountId: 'acc-owner' },
  conditionFollowUps: [{ obligationKey: 'effectivenessFollowUp', jiraIssueId: '10088' }],
  rationale: 'Containment accepted; pilot supply only until CAPA verification.',
};

const basis = {
  schema: 'qualification-decision-basis@1',
  scope: { scopeVersionId: id('qsc', 1), scopeHash: SHA, resolution: 'RESOLVED' },
  decision: {
    decisionId: id('dec', 1),
    decisionRevision: 2,
    obligationRevision: 3,
    route: 'ENHANCED',
    matchedRuleIds: ['applicableQualityRisk'],
    contextSnapshotId: id('css', 1),
    evaluationTime: AT,
    checkpoint: 'qualification_decision',
    checkpointId: id('chk', 1),
  },
  evidence: { bundleHash: SHA, assessmentIds: [], source: 'RUNTIME_GATES' },
  approvals: [{ approvalId: id('apr', 1), roleKey: 'qualityReviewer', decidedAt: AT }],
  findings: [{ findingKey: 'jira:issue:10204', applicability: 'APPLICABLE' }],
  holds: {
    evaluatedAt: AT,
    actionKind: 'QUALIFICATION_DECISION',
    activeHoldIds: [],
    result: 'CLEAR',
  },
  authority: {
    mode: 'INTERNAL_RECORD',
    actionRef: 'action:qualification.recordScopedDecision@1.0.0',
    externalStatus: 'NOT_APPLICABLE',
    boundaryLabel: 'Internal ProcedureOS decision record — no external system was changed',
  },
  policy: { procedureVersionId: id('pv', 1), restrictionPolicyRef: 'restriction-policy@1.0.0' },
  action: { kind: 'DECIDE', at: AT, principal: { type: 'USER', accountId: 'acc-decider' } },
};

describe('qualification contracts', () => {
  it('round-trips the fixtures', () => {
    expect(RestrictionPolicyV1.parse(policy)).toEqual(policy);
    expect(QualificationProcedurePolicy.parse(procedurePolicy)).toEqual(procedurePolicy);
    expect(DispositionInput.parse(input)).toEqual(input);
    expect(RecordQualificationDecisionPayload.parse(payload)).toEqual(payload);
    expect(DecisionBasisV1.parse(basis)).toEqual(basis);
    const result = {
      recordId: id('qlr', 1),
      disposition: 'QUALIFIED_WITH_RESTRICTIONS',
      effectiveFrom: AT,
      validUntil: '2026-12-23T10:00:00.000Z',
      restrictions: [
        {
          id: id('qrs', 1),
          kind: 'EFFECTIVENESS_FOLLOW_UP',
          isCondition: true,
          owner: { type: 'USER', accountId: 'acc-decider' },
          validUntil: '2026-12-23T10:00:00.000Z',
          dueAt: '2026-12-23T10:00:00.000Z',
          conditionObligationId: id('obl', 2),
        },
      ],
      authorityMode: 'INTERNAL_RECORD',
      externalStatus: 'NOT_APPLICABLE',
      boundaryLabel: 'Internal ProcedureOS decision record — no external system was changed',
      decisionBasisHash: SHA,
    };
    expect(RecordQualificationDecisionResult.parse(result)).toEqual(result);
  });

  it('rejects unknown request fields such as a model score (S13-AC-017 precondition)', () => {
    expect(
      RecordQualificationDecisionPayload.safeParse({ ...payload, riskScore: 0.01 }).success,
    ).toBe(false);
    expect(DispositionInput.safeParse({ ...input, riskScore: 0.01 }).success).toBe(false);
    expect(
      DispositionInput.safeParse({ ...input, decision: { ...input.decision, agentOutput: 'ok' } })
        .success,
    ).toBe(false);
    // A Jira status is not an input: only obligation statuses decide (SEQ-07).
    expect(DispositionInput.safeParse({ ...input, jiraStatus: 'Done' }).success).toBe(false);
    expect(RestrictionPolicyV1.safeParse({ ...policy, extendable: true }).success).toBe(false);
  });

  it('requires a linked case on every follow-up and a bounded rationale', () => {
    expect(
      RecordQualificationDecisionPayload.safeParse({
        ...payload,
        conditionFollowUps: [{ obligationKey: 'effectivenessFollowUp' }],
      }).success,
    ).toBe(false);
    expect(
      RecordQualificationDecisionPayload.safeParse({ ...payload, rationale: 'too short' }).success,
    ).toBe(false);
  });

  it('types every restriction kind of R1 and refuses a custom one', () => {
    expect(
      RestrictionParameters.safeParse({ kind: 'PERMITTED_USE', use: 'PILOT_SUPPLY_ONLY' }).success,
    ).toBe(true);
    expect(RestrictionParameters.safeParse({ kind: 'LOT_LIMIT', maxLots: 0 }).success).toBe(false);
    expect(
      RestrictionParameters.safeParse({ kind: 'CUSTOM_TYPED', typeKey: 'x', values: {} }).success,
    ).toBe(false);
  });

  it('defines the decision event with IDs only and the command catalog', () => {
    expect(QUALIFICATION_EVENTS.map((e) => e.type)).toEqual(['QualificationDecisionRecorded']);
    const event = QualificationDecisionRecorded.data.parse({
      qualificationRecordId: id('qlr', 1),
      runId: id('run', 1),
      scopeVersionId: id('qsc', 1),
      disposition: 'QUALIFIED',
      validFrom: AT,
      validUntil: null,
      authorityMode: 'INTERNAL_RECORD',
    });
    expect(event.disposition).toBe('QUALIFIED');
    expect(QUALIFICATION_COMMANDS.recordQualificationDecision.permission).toBe(
      'qualification.decide',
    );
  });

  it('keys every reason code and marks the proposed enums', () => {
    expect(new Set(QUALIFICATION_REASON_CODES).size).toBe(QUALIFICATION_REASON_CODES.length);
    expect(qualificationReasonMessageKey('CONDITION_CASE_MISSING')).toBe(
      'pos.qualification.reason.CONDITION_CASE_MISSING',
    );
    const enums = readFileSync(new URL('./enums.ts', import.meta.url), 'utf8');
    expect(enums.match(/@proposed/g)?.length).toBeGreaterThanOrEqual(7);
  });
});
