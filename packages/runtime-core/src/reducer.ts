import { sha256Canonical } from '@procedureos/contracts';
import type { ExecutionPrincipalRef, PrefixedId, RuntimeTypedValue } from '@procedureos/contracts';
import { INPUTS_ROOT } from './decision/inputs.js';
import { MAIN_TOKEN } from './graph/tokens.js';
import type { ExecutionGuardFacts } from './machine/execution.js';
import { isTerminalExecutionState, resolveExecutionTransition } from './machine/execution.js';
import { resolveStepTransition } from './machine/step.js';
import {
  approvalOutcome,
  completeStep,
  controlledStepCompleted,
  humanActivation,
  obligationsWaived,
  startStep,
  stepBlockCleared,
  stepBlocked,
} from './reducer/commands.js';
import { applyDecision, runBlockCleared, runBlocked } from './reducer/decision.js';
import { settle } from './reducer/graph.js';
import { Work, reject } from './reducer/work.js';
import type { ReduceResult, RuntimeRejection } from './types/effects.js';
import type { RuntimeEnv } from './types/env.js';
import type { RuntimeInput } from './types/inputs.js';
import type { RuntimeIr } from './types/ir-view.js';
import type { ExecRun, ExecState, ExecStep, ExecVariable } from './types/state.js';

/*
 * The reducer (T10-014, IF-27, design §5.5.1): `(ir, state, input, env) → state′ + effects +
 * events`. It applies one input, then runs auto-transitions to quiescence within the budget; on
 * overflow it sets `needsAdvance` and asks for `runtime.advance` (S10-DR-082). Pure and
 * deterministic: time, IDs and the evaluator come from `env`; nothing is read or written outside.
 * A refused input changes nothing and returns the rejection.
 */

export function reduce(
  ir: RuntimeIr,
  state: ExecState,
  input: RuntimeInput,
  env: RuntimeEnv,
): ReduceResult {
  if (ir.artifactHash !== state.run.artifactHash) {
    return { ok: false, rejection: reject('INTERNAL_ERROR', 'CUSTOM:IR_MISMATCH') };
  }
  if (isTerminalExecutionState(state.run.state)) {
    return { ok: false, rejection: reject('EXECUTION_NOT_ACTIONABLE') };
  }
  const w = new Work(ir, env, state);
  const rejection = apply(w, input);
  if (rejection !== null) return { ok: false, rejection };
  settle(w);
  return w.finish();
}

function apply(w: Work, input: RuntimeInput): RuntimeRejection | null {
  switch (input.kind) {
    case 'APPLY_DECISION':
      return applyDecision(w, input.decision, input.checkpointKind);
    case 'RUN_BLOCKED':
      return runBlocked(w, input.reasons);
    case 'RUN_BLOCK_CLEARED':
      return runBlockCleared(w, input.codes);
    case 'HUMAN_ACTIVATION':
      return humanActivation(w, input);
    case 'START_STEP':
      return startStep(w, input);
    case 'COMPLETE_STEP':
      return completeStep(w, input);
    case 'APPROVAL_OUTCOME':
      return approvalOutcome(w, input);
    case 'CONTROLLED_STEP_COMPLETED':
      return controlledStepCompleted(w, input);
    case 'STEP_BLOCKED':
      return stepBlocked(w, input);
    case 'STEP_BLOCK_CLEARED':
      return stepBlockCleared(w, input);
    case 'OBLIGATIONS_WAIVED':
      return obligationsWaived(w, input);
    case 'ADVANCE':
      w.run = { ...w.run, needsAdvance: false };
      return null;
  }
}

/** What `startExecution` pins on the new run (design §5.5.5); the shell checked the rest. */
export type StartExecutionInput = {
  readonly runId: ExecRun['runId'];
  readonly procedureId: ExecRun['procedureId'];
  readonly procedureVersionId: ExecRun['procedureVersionId'];
  readonly versionLabel: string;
  readonly dataOrigin: ExecRun['dataOrigin'];
  readonly initiatedBy: ExecutionPrincipalRef;
  readonly scopeVersionId: PrefixedId<'qsc'> | null;
  /** Run inputs by declared name. */
  readonly inputs: Readonly<Record<string, RuntimeTypedValue>>;
  /** E1 guard facts: `authorized`, `inputsValid` (S06 typing), `eligibleVersion`, holds. */
  readonly guards: ExecutionGuardFacts;
};

/**
 * Creates a run in `READY` (E1) with one `LOCKED` step per node (S1) and its inputs as
 * variables. The `run_start` checkpoint's decision then starts the graph (E2).
 */
export function startExecution(
  ir: RuntimeIr,
  start: StartExecutionInput,
  env: RuntimeEnv,
): ReduceResult {
  const declared = new Set(ir.inputs.map((d) => d.name));
  const coreValid =
    Object.keys(start.inputs).every((name) => declared.has(name)) &&
    ir.inputs.every((d) => !d.required || (start.inputs[d.name]?.t ?? 'null') !== 'null');
  const guards = start.guards;
  const t = resolveExecutionTransition(
    null,
    'START_EXECUTION',
    guards.inputsValid === undefined
      ? guards
      : { ...guards, inputsValid: guards.inputsValid && coreValid },
  );
  if (!t.ok) return { ok: false, rejection: reject(t.code, t.detail) };
  const created = resolveStepTransition(null, 'CREATE', {});
  if (!created.ok) return { ok: false, rejection: reject(created.code, created.detail) };

  const run: ExecRun = {
    runId: start.runId,
    procedureId: start.procedureId,
    procedureKey: ir.procedureKey,
    procedureVersionId: start.procedureVersionId,
    versionLabel: start.versionLabel,
    artifactHash: ir.artifactHash,
    state: 'READY',
    revisions: { execution: 1, context: 0, decision: 0, obligation: 0 },
    blockReasons: [],
    pause: null,
    terminal: null,
    currentDecisionId: null,
    currentSnapshotId: null,
    takenRoutes: {},
    finalDecisionAck: null,
    needsAdvance: false,
    dataOrigin: start.dataOrigin,
    startedAt: null,
    completedAt: null,
  };
  const steps: ExecStep[] = ir.nodes.map((node) => ({
    stepId: env.ids.next('stp'),
    nodeId: node.id,
    nodeType: node.type,
    tokenKey: MAIN_TOKEN,
    attempt: 1,
    iteration: 0,
    state: 'LOCKED',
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
  }));
  const variables: Record<string, ExecVariable> = {};
  for (const [name, value] of Object.entries(start.inputs)) {
    const key = `${INPUTS_ROOT}.${name}`;
    variables[key] = {
      key,
      version: 1,
      value,
      valueHash: sha256Canonical(value),
      sensitivity: 'INTERNAL',
      source: 'INPUT',
      writtenByStepId: null,
      decisionId: null,
    };
  }
  return {
    ok: true,
    state: { run, steps, obligations: [], variables },
    effects: [],
    events: [
      {
        type: 'ExecutionStarted',
        data: {
          runId: run.runId,
          procedureId: run.procedureId,
          versionId: run.procedureVersionId,
          artifactHash: run.artifactHash,
          ...(start.scopeVersionId === null ? {} : { scopeVersionId: start.scopeVersionId }),
          initiatedBy: start.initiatedBy,
          dataOrigin: run.dataOrigin,
        },
      },
    ],
    audits: [],
  };
}
