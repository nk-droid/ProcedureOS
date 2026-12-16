import type { Instant, Sha256, TenantId } from '@procedureos/contracts';
import { UlidGenerator } from '@procedureos/kernel';
import type { ExecState, ExecStep } from '@procedureos/runtime-core';
import type { RunHeader } from '../../src/modules/runtime/repo/state-repository.js';

/** Shared rows for the runtime integration tests (T10-016, T10-017, T10-025). */
export const AT = '2026-12-10T12:00:00.000Z' as Instant;
export const HASH = `sha256:${'0'.repeat(64)}` as Sha256;
const ids = new UlidGenerator();

export const header = (tenantId: TenantId): RunHeader => ({
  tenantId,
  initiatedBy: { type: 'USER', accountId: 'account-0001' },
  requesterAccountId: null,
  initiatingSurface: 'UI_GLOBAL_PAGE',
  inputsHash: HASH,
  namespace: 'demo:runtime',
  correlationId: ids.next('cor'),
  contextContractRef: null,
  rulesHash: null,
  authorityMode: null,
  qualificationScopeVersionId: null,
  scopeHash: null,
});

export const step = (overrides: Partial<ExecStep> = {}): ExecStep => ({
  stepId: ids.next('stp'),
  nodeId: 'inspectBatch',
  nodeType: 'human_task',
  tokenKey: 'main',
  attempt: 1,
  iteration: 0,
  state: 'READY',
  revision: 1,
  outcome: null,
  blockReasons: [],
  activationKind: 'GRAPH',
  activatedByDecisionId: null,
  assignmentRef: null,
  dueAt: null,
  readyAt: AT,
  startedAt: null,
  completedAt: null,
  completedBy: null,
  completionBasis: null,
  skipReason: null,
  waiverId: null,
  supersededByStepId: null,
  exceptionPath: false,
  ...overrides,
});

export function newState(): ExecState {
  const decisionId = ids.next('dec');
  return {
    run: {
      runId: ids.next('run'),
      procedureId: ids.next('prc'),
      procedureKey: 'incoming-inspection',
      procedureVersionId: ids.next('pv'),
      versionLabel: '1.0.0',
      artifactHash: HASH,
      state: 'RUNNING',
      revisions: { execution: 1, context: 1, decision: 1, obligation: 1 },
      blockReasons: [],
      pause: null,
      terminal: null,
      currentDecisionId: decisionId,
      currentSnapshotId: null,
      takenRoutes: {},
      finalDecisionAck: null,
      needsAdvance: false,
      dataOrigin: 'SYNTHETIC',
      startedAt: AT,
      completedAt: null,
    },
    steps: [step()],
    obligations: [
      {
        obligationId: ids.next('obl'),
        key: 'supplierCertificate',
        instanceSeq: 1,
        lifecycle: 'EXECUTION_GATE',
        applicability: 'ACTIVATED_BY_RULE',
        status: 'ACTIVE',
        activationState: 'ACTIVATED_BY_CURRENT_DECISION',
        activatedByDecisionId: decisionId,
        activatedAt: AT,
        activatedObligationRevision: 1,
        activatingRuleId: 'needsCertificate',
        activatingFacts: { inputNames: [], factIds: [], valuesHash: HASH, snapshotId: null },
        governingSource: { ruleProvenance: 'source-clause:qa-7.1' },
        evidenceContractRef: 'supplier-certificate@1',
        approvalRoleKey: null,
        nodeId: 'inspectBatch',
        waivable: true,
        reusePolicy: 'SAME_SUPPORTING_FACTS',
        currentDecisionId: decisionId,
        satisfied: null,
        reviewRequired: null,
        waiverId: null,
        trackedOnQualification: false,
        statusChangedAt: AT,
      },
    ],
    variables: {
      lotSize: {
        key: 'lotSize',
        version: 1,
        value: { t: 'integer', v: 40 },
        valueHash: HASH,
        sensitivity: 'INTERNAL',
        source: 'INPUT',
        writtenByStepId: null,
        decisionId: null,
      },
    },
  };
}
