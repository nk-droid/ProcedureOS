import { HASH, NOW, uid } from '../../__tests__/harness.js';

export const RUN_ID = uid('run', '01JRN1');
export const DECISION_ID = uid('dec', '01JDEC1');
export const SOURCE_ID = uid('src', '01JSRC1');

export function runView(overrides: Record<string, unknown> = {}) {
  return {
    runId: RUN_ID,
    procedure: {
      id: uid('prc', '01JPRC1'),
      key: 'manufacturing.scoped-supplier-qualification',
      versionId: uid('pv', '01JPV1'),
      versionLabel: '1.0.0',
      artifactHash: HASH,
    },
    state: 'RUNNING',
    blockReasons: [],
    dataOrigin: 'LIVE',
    revisions: { execution: 3, context: 1, decision: 1, obligation: 1 },
    obligations: {
      active: 2,
      requiresReview: 0,
      satisfied: 0,
      waived: 0,
      retired: 0,
      transferred: 0,
      breached: 0,
    },
    activeSteps: [
      {
        stepId: uid('stp', '01JSTP1'),
        nodeId: 'containmentReview',
        nodeType: 'human_task',
        state: 'READY',
        dueAt: '2026-12-17T10:00:00.000Z',
        blockReasons: [],
      },
    ],
    nextActions: [],
    linkedIssueRef: { issueId: '10101' },
    startedAt: NOW,
    currentDecision: {
      decisionId: DECISION_ID,
      route: 'ENHANCED',
      matchedRuleIds: ['applicableQualityRisk'],
      permittedDispositions: ['QUALIFIED_WITH_RESTRICTIONS'],
      evaluatedAt: NOW,
    },
    lastCheckpoint: {
      checkpointId: uid('chk', '01JCHK1'),
      kind: 'RUN_START',
      checkedAt: NOW,
      freshnessOk: true,
      coverageOk: true,
      toleranceSeconds: 120,
    },
    ...overrides,
  };
}

export function fact(overrides: Record<string, unknown> = {}) {
  return {
    path: 'qualityContext.applicableQualityRisk',
    value: true,
    state: 'known',
    provenanceClass: 'AUTHORITATIVE_SOURCE',
    graphAttributed: false,
    sources: [
      {
        objectKey: 'jira:issue:20204',
        displayKey: 'NCR-204',
        title: 'Open nonconformance at supplier site',
        version: null,
        checkedAt: NOW,
      },
    ],
    coverage: [
      { sourceKey: 'jiraFindings', coverage: 'COMPLETE_WITHIN_DECLARED_SCOPE', checkedAt: NOW },
    ],
    ...overrides,
  };
}

export function explanation(facts: unknown[], overrides: Record<string, unknown> = {}) {
  return {
    decisionId: DECISION_ID,
    runId: RUN_ID,
    generatedAt: NOW,
    chains: [
      {
        disclosureLevel: 'FULL',
        obligation: {
          obligationId: uid('obl', '01JBL1'),
          revision: 1,
          requiredActionKey: 'containmentEvidence',
          responsibleRole: 'qualityEngineer',
          status: 'ACTIVE',
        },
        rule: {
          ruleId: 'applicableQualityRisk',
          ruleVersion: '1.0.0',
          clauseRef: { sourceId: SOURCE_ID, anchor: 'id:SQ-4.5', sourceVersion: 3 },
        },
        facts,
        exclusions: [
          { objectKey: 'jira:issue:20219', displayKey: 'NCR-219', reasons: ['REVISION_MISMATCH'] },
        ],
        safeMessageKey: ['pos', 'context', 'explanation', 'obligationActive'].join('.'),
      },
    ],
    notices: ['DIRECT_SOURCE_FALLBACK'],
    consistency: { verifiedAt: NOW, toleranceSeconds: 120, atomicExternalLock: false },
    ...overrides,
  };
}

export function requiredEvidence(satisfied: boolean) {
  return {
    runRevision: 3,
    obligationRevision: 1,
    required: [
      {
        obligationId: uid('obl', '01JBL1'),
        obligationKey: 'containmentEvidence',
        lifecycle: 'EXECUTION_GATE',
        status: 'ACTIVE',
        contract: {
          ref: 'evidence:containment-record@1.0.0',
          title: 'Containment record',
          acceptedTypes: ['STRUCTURED_VALUE'],
          acceptableMethods: ['HUMAN_ATTESTED'],
          reviewerRole: { roleKey: 'qualityManager' },
        },
        current: [],
        gate: satisfied
          ? { satisfied: true, reasonCodes: [] }
          : { satisfied: false, blockReason: 'EVIDENCE_MISSING', reasonCodes: [] },
        nextAction: { kind: 'SUBMIT', roleKey: 'qualityEngineer', permitted: true },
      },
    ],
    resolved: [],
  };
}

export const REJECTED_ENTRY = {
  at: '2026-12-16T10:05:00.000Z',
  kind: 'REJECTED_ATTEMPT',
  eventType: 'CommandRejected',
  actor: { type: 'USER', ref: 'acct-engineer' },
  refs: { runId: RUN_ID },
  summary: {},
  rejected: {
    attemptedAt: '2026-12-16T10:05:00.000Z',
    command: 'recordQualificationDecision',
    code: 'OBLIGATION_UNSATISFIED',
    messageKey: 'pos.error.obligationUnsatisfied',
    surface: 'UI_GLOBAL_PAGE',
    principal: { type: 'USER', ref: 'acct-engineer' },
    correlationId: `cor_${'01JREJECT'.padEnd(26, '0')}`,
  },
  correlationId: `cor_${'01JREJECT'.padEnd(26, '0')}`,
};

export const STATE_ENTRY = {
  at: NOW,
  kind: 'STATE_CHANGE',
  eventType: 'ExecutionStarted',
  actor: { type: 'USER', ref: 'acct-engineer' },
  refs: { runId: RUN_ID },
  summary: { state: 'RUNNING' },
  correlationId: `cor_${'01JSTART'.padEnd(26, '0')}`,
};
