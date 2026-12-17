/*
 * The IR sections of the reference supplier qualification procedure v1.0.0 (S19 package, SRS
 * §8.5) that S13 reads, as the compiler emits them; synthetic test data for the qualification
 * integration tests. Mirrors `packages/industry-manufacturing/test/fixtures/qualification.ts`.
 */

const HASH = `sha256:${'a'.repeat(64)}`;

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
    // As the compiled demo procedure declares them (its revalidationCheckpoints).
    checkpoints: [
      { kind: 'RUN_START', nodes: ['evaluateQualityContext'] },
      { kind: 'QUALIFICATION_DECISION', nodes: ['recordQualificationDecision'] },
    ],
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
