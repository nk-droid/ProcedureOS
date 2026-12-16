import type { StepState } from '@procedureos/contracts';
import { MAIN_TOKEN } from '../../src/graph/tokens.js';
import type { RuntimeIr } from '../../src/types/ir-view.js';
import type { ExecRun, ExecStep } from '../../src/types/state.js';
import { ARTIFACT_HASH } from './reference.js';

/** A step row for `nodeId` with every optional column empty. */
export function stepRow(
  ir: RuntimeIr,
  nodeId: string,
  state: StepState,
  overrides: Partial<ExecStep> = {},
): ExecStep {
  const node = ir.nodes.find((n) => n.id === nodeId);
  if (node === undefined) throw new Error(`no node ${nodeId}`);
  return {
    stepId: `stp_${nodeId.toUpperCase().padEnd(26, '0').slice(0, 26)}`,
    nodeId,
    nodeType: node.type,
    tokenKey: MAIN_TOKEN,
    attempt: 1,
    iteration: 0,
    state,
    revision: 1,
    outcome: null,
    blockReasons: [],
    activationKind: 'GRAPH',
    activatedByDecisionId: null,
    assignmentRef: null,
    dueAt: null,
    readyAt: null,
    startedAt: null,
    completedAt: null,
    completedBy: null,
    completionBasis: null,
    skipReason: null,
    waiverId: null,
    supersededByStepId: null,
    exceptionPath: false,
    ...overrides,
  };
}

/** One step per IR node: `LOCKED` unless `states` says otherwise; `outcomes` per node. */
export function stepsOf(
  ir: RuntimeIr,
  states: Readonly<Record<string, StepState>>,
  outcomes: Readonly<Record<string, string>> = {},
): ExecStep[] {
  return ir.nodes.map((node) =>
    stepRow(ir, node.id, states[node.id] ?? 'LOCKED', { outcome: outcomes[node.id] ?? null }),
  );
}

/** A `RUNNING` run of the reference procedure with nothing decided yet. */
export function runRow(overrides: Partial<ExecRun> = {}): ExecRun {
  return {
    runId: 'run_01JF0000000000000000000001',
    procedureId: 'prc_01JF0000000000000000000001',
    procedureKey: 'supplierQualification',
    procedureVersionId: 'pv_01JF0000000000000000000001',
    versionLabel: '1.0.0',
    artifactHash: ARTIFACT_HASH,
    state: 'RUNNING',
    revisions: { execution: 1, context: 0, decision: 0, obligation: 0 },
    blockReasons: [],
    pause: null,
    terminal: null,
    currentDecisionId: null,
    currentSnapshotId: null,
    takenRoutes: {},
    finalDecisionAck: null,
    needsAdvance: false,
    dataOrigin: 'SYNTHETIC',
    startedAt: null,
    completedAt: null,
    ...overrides,
  };
}
