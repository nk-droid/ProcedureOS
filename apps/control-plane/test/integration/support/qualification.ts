import { DispositionInput } from '@procedureos/contracts';
import type {
  CurrentRecordView,
  Instant,
  QualificationProcedurePolicy,
  ScopeIdentity,
} from '@procedureos/contracts';
import { UlidGenerator } from '@procedureos/kernel';
import { manufacturingQualificationEngine as engine } from '../../../src/composition/industry.js';
import type { DecisionWrite } from '../../../src/modules/qualification/app/persist-decision.js';
import {
  decisionBasis,
  findingsBasis,
} from '../../../src/modules/qualification/domain/decision-basis.js';
import { referenceIR } from './qualification-ir.js';

/*
 * Synthetic decisions for the qualification integration tests: the reference procedure's policy as
 * the manufacturing engine reads it, the F-NORMAL (STANDARD → QUALIFIED) and F-ADVERSE (ENHANCED →
 * QUALIFIED_WITH_RESTRICTIONS) disposition inputs, and the write the command makes for them.
 */

export const ids = new UlidGenerator();
export const DAY = 86_400_000;
export const plusDays = (at: string, days: number) =>
  new Date(Date.parse(at) + days * DAY).toISOString() as Instant;
export const sha = (n: number) => `sha256:${n.toString(16).padStart(64, '0')}`;

export const ACCOUNTS = {
  decider: '557058:control-owner',
  qualityReviewer: '557058:quality-reviewer',
  complianceReviewer: '557058:compliance-reviewer',
  qualityOwner: '557058:quality-owner',
  financeApprover: '557058:finance-approver',
} as const;

export function referencePolicy(procedureVersionId: string): QualificationProcedurePolicy {
  const read = engine.readProcedure(referenceIR(), procedureVersionId);
  if (!read.ok) throw new Error(`reference policy did not read: ${read.paths.join(', ')}`);
  return read.policy;
}

/** The facts that differ between test decisions; the rest is the reference run. */
export type DecisionFacts = {
  readonly runId?: string;
  readonly decisionId?: string;
  readonly decisionRevision?: number;
  readonly obligationRevision?: number;
  readonly scopeVersionId: string;
  readonly scopeHash?: string;
  readonly identityKey?: string;
  readonly at: Instant;
  readonly decider?: string;
  readonly current?: CurrentRecordView | null;
  readonly supersedesRecordId?: string | null;
  readonly sandbox?: boolean;
  readonly procedureVersionId?: string;
  readonly permittedDispositions?: readonly string[];
};

const gate = (key: string, status = 'SATISFIED', lifecycle = 'EXECUTION_GATE') => ({
  obligationId: ids.next('obl'),
  key,
  lifecycle,
  status,
});
const approval = (roleKey: string, approverAccountId: string, at: Instant) => ({
  approvalId: ids.next('apr'),
  roleKey,
  approverAccountId,
  decidedAt: plusDays(at, -1),
});

function common(f: DecisionFacts) {
  const revision = f.decisionRevision ?? 1;
  return {
    schema: 'qualification-disposition-input@1',
    policy: referencePolicy(f.procedureVersionId ?? ids.next('pv')),
    requestedValidUntil: null,
    expectedDecisionRevision: revision,
    expectedObligationRevision: f.obligationRevision ?? 1,
    expectedScopeVersionId: f.scopeVersionId,
    contextState: 'COMPLETE',
    scope: {
      scopeVersionId: f.scopeVersionId,
      scopeHash: f.scopeHash ?? sha(1),
      identityKey: f.identityKey ?? sha(2),
      status: 'RESOLVED',
      review: 'AUTO_RESOLVED',
    },
    activeHoldIds: [],
    prerequisites: { satisfied: true, missingObligationKeys: [] },
    restrictionInputs: { receivingInspectionPlanRef: null },
    supersedesRecordId: f.supersedesRecordId ?? null,
    current: f.current ?? null,
    decider: { accountId: f.decider ?? ACCOUNTS.decider },
    sandbox: f.sandbox ?? false,
    at: f.at,
  };
}

/** F-NORMAL: the STANDARD route, an unrestricted disposition bounded by evidence expiry. */
export function standardInput(f: DecisionFacts): DispositionInput {
  return DispositionInput.parse({
    ...common(f),
    requestedDisposition: 'QUALIFIED',
    decision: {
      runId: f.runId ?? ids.next('run'),
      decisionId: f.decisionId ?? ids.next('dec'),
      decisionRevision: f.decisionRevision ?? 1,
      obligationRevision: f.obligationRevision ?? 1,
      route: 'STANDARD',
      permittedDispositions: f.permittedDispositions ?? ['QUALIFIED'],
      matchedRuleIds: ['verifiedOrdinaryContext'],
    },
    obligations: [gate('financeApproval'), gate('supplierIdentity')],
    approvals: [approval('financeApprover', ACCOUNTS.financeApprover, f.at)],
    namedQualityOwner: null,
    conditionFollowUps: [],
    findingKeys: [],
    evidenceExpiry: plusDays(f.at, 365),
  });
}

/** F-ADVERSE: the ENHANCED route after an open finding, a restricted disposition. */
export function restrictedInput(f: DecisionFacts): DispositionInput {
  return DispositionInput.parse({
    ...common(f),
    requestedDisposition: 'QUALIFIED_WITH_RESTRICTIONS',
    restrictionInputs: { receivingInspectionPlanRef: 'inspection-plan:receiving-enhanced' },
    decision: {
      runId: f.runId ?? ids.next('run'),
      decisionId: f.decisionId ?? ids.next('dec'),
      decisionRevision: f.decisionRevision ?? 1,
      obligationRevision: f.obligationRevision ?? 1,
      route: 'ENHANCED',
      permittedDispositions: f.permittedDispositions ?? ['QUALIFIED_WITH_RESTRICTIONS'],
      matchedRuleIds: ['applicableQualityRisk'],
    },
    obligations: [
      gate('complianceReview'),
      gate('containment'),
      gate('effectivenessFollowUp', 'ACTIVE', 'QUALIFICATION_CONDITION'),
      gate('financeApproval'),
      gate('independentQuality'),
      gate('restrictedDisposition'),
      gate('supplierIdentity'),
    ],
    approvals: [
      approval('financeApprover', ACCOUNTS.financeApprover, f.at),
      approval('qualityReviewer', ACCOUNTS.qualityReviewer, f.at),
      approval('complianceReviewer', ACCOUNTS.complianceReviewer, f.at),
      approval('controlOwner', f.decider ?? ACCOUNTS.decider, f.at),
    ],
    namedQualityOwner: { accountId: ACCOUNTS.qualityOwner, holdsRole: true },
    conditionFollowUps: [
      {
        obligationKey: 'effectivenessFollowUp',
        capaLinkId: ids.next('cap'),
        jiraIssueId: null,
        dueAt: null,
      },
    ],
    findingKeys: ['finding-open-1'],
    evidenceExpiry: null,
  });
}

/** A complete scope identity whose key is `identityKey`. */
export function identityOf(identityKey: string): ScopeIdentity {
  return {
    identityKey,
    supplierLegalEntityId: 'supplier-1',
    supplierSiteId: 'site-1',
    receivingPlantId: 'plant-1',
    subjectKind: 'COMPONENT_REVISION',
    subjectId: 'component-1',
    subjectRevision: 'C',
  };
}

/** The write `recordQualificationDecision` makes for a permitted input; throws if not permitted. */
export function decisionWrite(
  tenantId: string,
  input: DispositionInput,
  options: { readonly recordId?: string; readonly stepId?: string } = {},
): DecisionWrite {
  const outcome = engine.checkDisposition(input);
  if (!outcome.permitted) throw new Error(`not permitted: ${outcome.reasons.join(', ')}`);
  const derived = outcome.derived;
  const scope = input.scope;
  if (scope === null) throw new Error('a permitted decision has a scope');
  const decider = { type: 'USER' as const, accountId: input.decider.accountId };
  const dataOrigin = input.sandbox ? 'SANDBOX' : 'SYNTHETIC';
  const externalStatus = 'NOT_APPLICABLE' as const;
  const { basis, hash } = decisionBasis({
    scope: {
      scopeVersionId: scope.scopeVersionId,
      scopeHash: scope.scopeHash,
      resolution: 'RESOLVED',
    },
    decision: {
      decisionId: input.decision.decisionId,
      decisionRevision: input.decision.decisionRevision,
      obligationRevision: input.decision.obligationRevision,
      route: input.decision.route,
      matchedRuleIds: input.decision.matchedRuleIds,
      contextSnapshotId: ids.next('css'),
      evaluationTime: input.at,
      checkpoint: 'qualification_decision',
      checkpointId: ids.next('chk'),
    },
    evidence: { bundleHash: sha(3), assessmentIds: [], source: 'RUNTIME_GATES' },
    approvals: input.approvals.map((a) => ({
      approvalId: a.approvalId,
      roleKey: a.roleKey,
      decidedAt: a.decidedAt,
    })),
    findings: findingsBasis(input.findingKeys),
    holds: {
      evaluatedAt: input.at,
      actionKind: 'QUALIFICATION_DECISION',
      activeHoldIds: [],
      result: 'CLEAR',
    },
    authority: {
      mode: input.policy.authority.mode,
      actionRef: input.policy.authority.actionRef,
      externalStatus,
      boundaryLabel: input.policy.authority.boundaryLabel,
    },
    policy: {
      procedureVersionId: input.policy.procedureVersionId,
      restrictionPolicyRef: input.policy.restrictionPolicyRef,
    },
    action: { kind: 'DECIDE', at: input.at, principal: decider },
  });
  const recordId = options.recordId ?? ids.next('qlr');
  return {
    tenantId,
    scope: {
      id: scope.scopeVersionId,
      identity: identityOf(scope.identityKey),
      scopeHash: scope.scopeHash,
      resolution: { source: 'CONTEXT_SNAPSHOT' },
      sourceSnapshotId: basis.decision.contextSnapshotId,
      runId: input.decision.runId,
      createdBy: decider,
      dataOrigin,
      namespace: null,
    },
    record: {
      id: recordId,
      scopeId: scope.scopeVersionId,
      scopeHash: scope.scopeHash,
      identityKey: scope.identityKey,
      procedureVersionId: input.policy.procedureVersionId,
      runId: input.decision.runId,
      decisionId: input.decision.decisionId,
      decisionRevision: input.decision.decisionRevision,
      obligationRevision: input.decision.obligationRevision,
      stepId: options.stepId ?? ids.next('stp'),
      route: input.decision.route,
      disposition: derived.disposition,
      reason: 'Synthetic rationale for the integration test.',
      issuedAt: input.at,
      effectiveFrom: derived.effectiveFrom,
      validUntil: derived.validUntil,
      supersedesRecordId: derived.supersede?.recordId ?? null,
      restrictionPolicyRef: input.policy.restrictionPolicyRef,
      authority: input.policy.authority,
      externalStatus,
      evidenceBundleHash: basis.evidence.bundleHash,
      evidenceAssessmentIds: [],
      approvalIds: input.approvals.map((a) => a.approvalId),
      findingRefs: basis.findings,
      decisionBasis: basis,
      decisionBasisHash: hash,
      dispositionInput: input,
      decidedBy: decider,
      sandbox: input.sandbox,
      dataOrigin,
      namespace: null,
    },
    derived,
    restrictionIds: derived.restrictions.map(() => ids.next('qrs')),
    at: input.at,
  };
}
