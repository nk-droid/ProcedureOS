import { DispositionInput, QualificationProcedurePolicy } from '@procedureos/contracts';
import type { Instant } from '@procedureos/contracts';
import { readProcedurePolicy } from '../../src/domain/disposition/policy-model.js';

/*
 * Synthetic fixtures for the S13 disposition tests: the IR sections of the reference supplier
 * qualification procedure v1.0.0 (S19 package, SRS §8.5) as the compiler emits them, and
 * disposition inputs for its restricted (ENHANCED) and standard routes. All data is synthetic.
 */

const HASH = `sha256:${'a'.repeat(64)}`;

/** A well-formed prefixed ID, e.g. `id('run', 1)`. */
export const id = (prefix: string, n: number) => `${prefix}_01JF${String(n).padStart(22, '0')}`;

export const AT = '2027-01-11T09:00:00.000Z' as Instant;
export const DAY = 86_400_000;
export const plusDays = (at: string, days: number) =>
  new Date(Date.parse(at) + days * DAY).toISOString() as Instant;

export const ACCOUNTS = {
  decider: '557058:control-owner',
  qualityReviewer: '557058:quality-reviewer',
  complianceReviewer: '557058:compliance-reviewer',
  qualityOwner: '557058:quality-owner',
  financeApprover: '557058:finance-approver',
} as const;

const expr = (src: string) => ({
  src,
  ast: { k: 'ref' },
  type: { kind: 'boolean' as const, nullable: true },
  refs: [],
  contextRefs: ['qualityContext'],
});
const outcome = (
  route: string,
  routeClass: 'PROCEED' | 'REVIEW' | 'HOLD',
  permittedDispositions: string[],
  activate: string[] = [],
) => ({ route, routeClass, permittedDispositions, activate });
const rule = (id: string, order: number, TRUE: ReturnType<typeof outcome>) => ({
  id,
  order,
  when: expr(id),
  inputs: [],
  outcomes: { TRUE, FALSE: 'NEXT', UNKNOWN: outcome('CONTEXT_REVIEW', 'REVIEW', []) },
  appliesTo: null,
  provenance: [],
  rationale: null,
});
const role = (key: string, mappingKey: string) => ({
  key,
  mappingKey,
  minMembers: 1,
  allowGroups: false,
  label: { key: `roles.${key}.label` },
});
type ObligationSpec = {
  kind?: 'ALWAYS' | 'ALWAYS_BEFORE_QUALIFICATION' | 'ACTIVATED_BY_RULE';
  lifecycle?: 'EXECUTION_GATE' | 'QUALIFICATION_CONDITION';
  node: string;
  evidenceContract?: string;
  approvalRole?: string;
  owner?: string;
  dueWithin?: string;
  breachPolicy?: string;
};
const obligation = (id: string, spec: ObligationSpec) => ({
  id,
  label: { key: `obligations.${id}.label` },
  applicability: {
    kind: spec.kind ?? 'ACTIVATED_BY_RULE',
    when: null,
    activatedBy:
      (spec.kind ?? 'ACTIVATED_BY_RULE') === 'ACTIVATED_BY_RULE' ? ['applicableQualityRisk'] : [],
  },
  lifecycle: spec.lifecycle ?? 'EXECUTION_GATE',
  satisfiedBy: {
    node: spec.node,
    evidenceContract: spec.evidenceContract ?? null,
    approvalRole: spec.approvalRole ?? null,
    approvalOutcome: spec.approvalRole === undefined ? null : 'APPROVE',
  },
  waivable: false,
  owner: spec.owner ?? null,
  dueWithin: spec.dueWithin ?? null,
  breachPolicy: spec.breachPolicy ?? null,
  retirement: 'EXPLICIT_AUTHORIZED_DISPOSITION',
  preserveOriginalDecision: true,
  provenance: [],
});

/** The IR sections S13 reads, as the reference procedure compiles (obligations sorted by key). */
export function referenceIR(): Record<string, unknown> {
  return {
    roles: [
      role('complianceReviewer', 'role-mapping:compliance'),
      role('controlOwner', 'role-mapping:qualification-control-owner'),
      role('financeApprover', 'role-mapping:finance-approvers'),
      role('procurementOwner', 'role-mapping:procurement'),
      role('qualityReviewer', 'role-mapping:supplier-quality'),
    ],
    policies: {
      requesterSelfApproval: 'FORBIDDEN',
      evidencePerformerSoleApproval: 'FORBIDDEN',
      authorPublisherSeparation: 'REQUIRED',
      obligationRetirement: 'EXPLICIT_AUTHORIZED_DISPOSITION',
      preserveOriginalDecision: true,
      defaultLifecycle: 'EXECUTION_GATE',
      waivers: { requireExpiry: true, maxDuration: 'P30D', approverRole: null },
      separationOfDuties: [
        {
          id: 'restrictedDispositionIndependentOfQualityReviewer',
          kind: 'DISTINCT_PERFORMERS',
          nodes: ['qualityReview', 'approveRestrictedDisposition'],
        },
      ],
    },
    qualificationScope: {
      kind: 'component_revision',
      subjectKind: null,
      bindings: { supplier: expr('inputs.supplierId') },
      missingDimension: 'REQUIRE_IDENTITY_REVIEW',
      broadening: 'EXPLICIT_REVIEWED_SCOPE_VERSION_ONLY',
      membershipRef: null,
    },
    decisionRules: {
      evaluation: 'FIRST_MATCH_IN_DECLARED_ORDER',
      output: {
        name: 'qualityDecision',
        schemaRef: 'schema:qualification-route@1.0.0',
        schemaHash: HASH,
        fields: ['route', 'permittedDispositions'],
      },
      routeClasses: {
        STANDARD: 'PROCEED',
        ENHANCED: 'PROCEED',
        CONTEXT_REVIEW: 'REVIEW',
        HOLD: 'HOLD',
      },
      evaluatedAt: ['evaluateQualityContext'],
      otherwise: outcome('CONTEXT_REVIEW', 'REVIEW', []),
      rules: [
        rule('unresolvedContext', 0, outcome('CONTEXT_REVIEW', 'REVIEW', [])),
        rule('nonWaivableQualityBlock', 1, outcome('HOLD', 'HOLD', [])),
        rule(
          'applicableQualityRisk',
          2,
          outcome(
            'ENHANCED',
            'PROCEED',
            ['QUALIFIED_WITH_RESTRICTIONS'],
            [
              'containment',
              'independentQuality',
              'complianceReview',
              'restrictedDisposition',
              'effectivenessFollowUp',
            ],
          ),
        ),
        rule('verifiedOrdinaryContext', 3, outcome('STANDARD', 'PROCEED', ['QUALIFIED'])),
      ],
    },
    obligations: [
      obligation('complianceReview', {
        node: 'complianceReview',
        approvalRole: 'complianceReviewer',
        evidenceContract: 'evidence:compliance-review@1.0.0',
      }),
      obligation('containment', {
        node: 'collectContainment',
        evidenceContract: 'evidence:scoped-containment@1.0.0',
      }),
      obligation('effectivenessFollowUp', {
        node: 'recordQualificationDecision',
        lifecycle: 'QUALIFICATION_CONDITION',
        owner: 'controlOwner',
        dueWithin: 'P7D',
        breachPolicy: 'HOLD_QUALIFICATION',
      }),
      obligation('financeApproval', {
        kind: 'ALWAYS_BEFORE_QUALIFICATION',
        node: 'financeApproval',
        approvalRole: 'financeApprover',
      }),
      obligation('independentQuality', {
        node: 'qualityReview',
        approvalRole: 'qualityReviewer',
        evidenceContract: 'evidence:quality-review@1.0.0',
      }),
      obligation('restrictedDisposition', {
        node: 'approveRestrictedDisposition',
        approvalRole: 'controlOwner',
        evidenceContract: 'evidence:restricted-disposition@1.0.0',
      }),
      obligation('supplierIdentity', {
        kind: 'ALWAYS',
        node: 'collectSupplierIdentity',
        evidenceContract: 'evidence:supplier-identity@1.0.0',
      }),
    ],
    restrictionPolicy: {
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
    },
    decisionAuthority: {
      mode: 'INTERNAL_RECORD',
      actionRef: 'action:qualification.recordScopedDecision@1.0.0',
      actionHash: HASH,
      requires: [
        'ALL_APPLICABLE_EXECUTION_GATE_OBLIGATIONS_SATISFIED',
        'CURRENT_SCOPE_AND_DECISION_REVISION',
        'DISPOSITION_PERMITTED_BY_APPROVED_POLICY',
        'NO_EFFECTIVE_BLOCKING_HOLD',
      ],
      externalEffectClaim: 'NONE',
      externalAdapterRef: null,
      consumingProcess: null,
    },
  };
}

export const PROCEDURE_VERSION_ID = id('pv', 1);

export function referencePolicy(ir: Record<string, unknown> = referenceIR()) {
  const read = readProcedurePolicy(ir, PROCEDURE_VERSION_ID);
  if (!read.ok) throw new Error(`reference policy did not read: ${read.paths.join(', ')}`);
  return QualificationProcedurePolicy.parse(read.policy);
}

const OBLIGATION_IDS: Record<string, string> = {
  complianceReview: id('obl', 1),
  containment: id('obl', 2),
  effectivenessFollowUp: id('obl', 3),
  financeApproval: id('obl', 4),
  independentQuality: id('obl', 5),
  restrictedDisposition: id('obl', 6),
  supplierIdentity: id('obl', 7),
};
export const obligationId = (key: string) => OBLIGATION_IDS[key] ?? id('obl', 99);

const gate = (key: string, status = 'SATISFIED') => ({
  obligationId: obligationId(key),
  key,
  lifecycle: 'EXECUTION_GATE',
  status,
});

/** F-ADVERSE: the ENHANCED route, every gate met, asking for a restricted disposition. */
export function restrictedInput(overrides: Partial<Record<keyof DispositionInput, unknown>> = {}) {
  return DispositionInput.parse({
    schema: 'qualification-disposition-input@1',
    policy: referencePolicy(),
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
      scopeHash: `sha256:${'1'.repeat(64)}`,
      identityKey: `sha256:${'2'.repeat(64)}`,
      status: 'RESOLVED',
      review: 'AUTO_RESOLVED',
    },
    activeHoldIds: [],
    prerequisites: { satisfied: true, missingObligationKeys: [] },
    obligations: [
      gate('complianceReview'),
      gate('containment'),
      {
        obligationId: obligationId('effectivenessFollowUp'),
        key: 'effectivenessFollowUp',
        lifecycle: 'QUALIFICATION_CONDITION',
        status: 'ACTIVE',
      },
      gate('financeApproval'),
      gate('independentQuality'),
      gate('restrictedDisposition'),
      gate('supplierIdentity'),
    ],
    approvals: [
      approval(1, 'financeApprover', ACCOUNTS.financeApprover),
      approval(2, 'qualityReviewer', ACCOUNTS.qualityReviewer),
      approval(3, 'complianceReviewer', ACCOUNTS.complianceReviewer),
      approval(4, 'controlOwner', ACCOUNTS.decider),
    ],
    namedQualityOwner: { accountId: ACCOUNTS.qualityOwner, holdsRole: true },
    restrictionInputs: { receivingInspectionPlanRef: 'inspection-plan:receiving-enhanced' },
    conditionFollowUps: [
      {
        obligationKey: 'effectivenessFollowUp',
        capaLinkId: id('cap', 1),
        jiraIssueId: null,
        dueAt: null,
      },
    ],
    findingKeys: ['finding-b', 'finding-a'],
    evidenceExpiry: null,
    supersedesRecordId: null,
    current: null,
    decider: { accountId: ACCOUNTS.decider },
    sandbox: false,
    at: AT,
    ...overrides,
  });
}

export function approval(n: number, roleKey: string, approverAccountId: string) {
  return { approvalId: id('apr', n), roleKey, approverAccountId, decidedAt: plusDays(AT, -1) };
}

/** F-NORMAL: the STANDARD route asking for an unrestricted disposition, bounded by evidence. */
export function standardInput(overrides: Partial<Record<keyof DispositionInput, unknown>> = {}) {
  const base = restrictedInput();
  return DispositionInput.parse({
    ...base,
    requestedDisposition: 'QUALIFIED',
    decision: {
      ...base.decision,
      route: 'STANDARD',
      permittedDispositions: ['QUALIFIED'],
      matchedRuleIds: ['verifiedOrdinaryContext'],
    },
    obligations: [gate('financeApproval'), gate('supplierIdentity')],
    approvals: [approval(1, 'financeApprover', ACCOUNTS.financeApprover)],
    namedQualityOwner: null,
    conditionFollowUps: [],
    findingKeys: [],
    evidenceExpiry: plusDays(AT, 365),
    ...overrides,
  });
}

/** A current record for the same scope identity and authority mode. */
export function currentRecord(overrides: Record<string, unknown> = {}) {
  return {
    recordId: id('qlr', 9),
    revision: 1,
    runId: id('run', 9),
    decisionId: id('dec', 9),
    decisionRevision: 1,
    disposition: 'QUALIFIED_WITH_RESTRICTIONS',
    authorityMode: 'INTERNAL_RECORD',
    effectiveFrom: plusDays(AT, -3),
    effectiveUntil: null,
    validUntil: plusDays(AT, 4),
    sandbox: false,
    ...overrides,
  };
}
