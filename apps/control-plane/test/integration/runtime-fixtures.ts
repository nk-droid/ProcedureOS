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

/** A `decision_evaluations` row (columns as SQL). */
export const decision = (runId: string, n: number) => ({
  id: ids.next('dec'),
  run_id: runId,
  evaluation_kind: 'CONTEXT_RULES',
  checkpoint_attempt_key: `attempt-${String(n)}`,
  execution_revision: 1,
  decision_revision: n,
  obligation_revision: n,
  procedure_version_id: 'pv_01JF0000000000000000000001',
  artifact_hash: HASH,
  rules_hash: HASH,
  rule_set_provenance: JSON.stringify({ provenance: 'source-clause:qa-7.1', ruleVersions: {} }),
  inputs: '[]',
  material_inputs_hash: HASH,
  evaluation_time: '2026-12-10T12:00:00.000Z',
  principal: JSON.stringify({ type: 'SYSTEM_JOB', policyVersionId: 'pol-1' }),
  rule_results: '[]',
  matched_rule_ids: [],
  route: 'STANDARD',
  reason_codes: [],
  permitted_dispositions: [],
  activated_obligations: '[]',
  runtime_core_version: '0.1.0',
  evaluation_hash: HASH,
  data_origin: 'SYNTHETIC',
});

/** An `execution_checkpoints` row (columns as SQL). */
export const checkpoint = (runId: string) => ({
  id: ids.next('chk'),
  run_id: runId,
  kind: 'RUN_START',
  causation_id: ids.next('cor'),
  sources: '[]',
  checked_at: '2026-12-10T12:00:00.000Z',
  freshness_ok: true,
  coverage_ok: true,
  block_codes: [],
  outcome: 'NEW_DECISION',
  holds_evaluated: '[]',
  principal: JSON.stringify({ type: 'SYSTEM_JOB' }),
  consistency: JSON.stringify({ externalLock: 'NONE', adapterLimits: [] }),
  data_origin: 'SYNTHETIC',
});
