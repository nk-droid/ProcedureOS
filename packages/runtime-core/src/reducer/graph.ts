import type {
  BlockReason,
  NodeType,
  PrefixedId,
  StepClosureReason,
  StepCompletionBasis,
} from '@procedureos/contracts';
import { blockReason } from '../blocks/reasons.js';
import { evaluateCompletion } from '../completion/evaluate.js';
import { deadNodes } from '../graph/dead-path.js';
import { byTokenAndNode } from '../graph/tokens.js';
import { EXCEPTION_TOKENS, chooseEdge, defaultOutcome } from '../graph/traverse.js';
import type { GuardTruth } from '../graph/traverse.js';
import { isTerminalExecutionState, resolveExecutionTransition } from '../machine/execution.js';
import { resolveStepTransition, stepWaivable } from '../machine/step.js';
import type { RuntimeEdge, RuntimeNode } from '../types/ir-view.js';
import type { ExecStep } from '../types/state.js';
import type { Work } from './work.js';

/*
 * Token movement and auto-transitions (T10-014, design §5.5.1–§5.5.4). System nodes (start,
 * decision, validation, end) advance on their own in `(token_key, node_id, attempt)` order until
 * nothing moves or the budget runs out; human nodes become `READY` and ask S11 to activate them.
 * A run-level block or a pause stops auto-transitions; commands still apply.
 */

const SYSTEM_NODES: readonly NodeType[] = ['start', 'decision', 'validation', 'end'];
const HUMAN_NODES: readonly NodeType[] = ['human_task', 'evidence_collection', 'approval'];

export const isHumanNode = (type: NodeType) => HUMAN_NODES.includes(type);

/** What a completion rested on: the run's current decision and revisions. */
export function basisOf(w: Work, extra: Partial<StepCompletionBasis> = {}): StepCompletionBasis {
  return {
    decisionId: w.run.currentDecisionId,
    decisionRevision: w.run.revisions.decision,
    obligationRevision: w.run.revisions.obligation,
    ...extra,
  };
}

/** Moves the token along `edge`: a `LOCKED` target becomes `READY` (S2). */
function arrive(w: Work, edge: RuntimeEdge, from: ExecStep): void {
  const target = w.current(edge.to, from.tokenKey);
  const node = w.node(edge.to);
  if (target?.state !== 'LOCKED' || node === undefined) return;
  // R1 IR has no `requiresObligations` (adapter), so nothing holds a reached node back.
  const t = resolveStepTransition('LOCKED', 'TOKEN_ARRIVED', { prerequisitesBlocking: false });
  if (!t.ok) return;
  const exceptionPath =
    from.exceptionPath || (from.outcome !== null && EXCEPTION_TOKENS.includes(from.outcome));
  w.putStep(
    {
      ...target,
      state: 'READY',
      readyAt: w.now,
      activatedByDecisionId: w.run.currentDecisionId,
      exceptionPath,
    },
    'TOKEN_ARRIVED',
  );
  const ready = w.step(target.stepId);
  if (ready !== undefined && waiveStep(w, ready, null)) return;
  if (isHumanNode(node.type))
    w.effects.push({ kind: 'ACTIVATE_HUMAN_STEP', stepId: target.stepId });
}

/** Tells S11 a human step closed. */
export function closeHuman(w: Work, step: ExecStep, reason: StepClosureReason): void {
  if (isHumanNode(step.nodeType)) {
    w.effects.push({ kind: 'CLOSE_HUMAN_STEP', stepId: step.stepId, reason });
  }
}

/**
 * S15: a reached step whose every obligation is waived ends `WAIVED` and the token moves on with
 * the node's default outcome. `true` when the step was waived.
 */
export function waiveStep(w: Work, step: ExecStep, waiverId: PrefixedId<'wvr'> | null): boolean {
  const node = w.node(step.nodeId);
  if (node === undefined) return false;
  const linked = w.obligations.filter(
    (o) => o.nodeId === step.nodeId && o.status !== 'RETIRED' && o.status !== 'TRANSFERRED',
  );
  if (stepWaivable(linked) !== true) return false;
  const t = resolveStepTransition(step.state, 'ALL_OBLIGATIONS_WAIVED', {
    linkedObligations: linked,
  });
  if (!t.ok) return false;
  const waived: ExecStep = {
    ...step,
    state: 'WAIVED',
    outcome: defaultOutcome(node),
    waiverId: waiverId ?? linked[0]?.waiverId ?? null,
    completedAt: w.now,
    blockReasons: [],
  };
  w.putStep(waived, 'ALL_OBLIGATIONS_WAIVED');
  closeHuman(w, waived, 'WAIVED');
  follow(w, waived);
  return true;
}

/** Follows the edge a finished step takes (by its outcome), if any. */
export function follow(w: Work, step: ExecStep): void {
  const node = w.node(step.nodeId);
  if (node === undefined || node.type === 'end') return;
  const edge = chooseEdge(w.ir, node, step.outcome, (e) => guardTruth(w, e));
  if (edge !== null) arrive(w, edge, step);
}

function guardTruth(w: Work, edge: RuntimeEdge): GuardTruth {
  if (edge.guard === null) return 'FALSE';
  const result = w.env.evaluator.evaluate(edge.guard, w.bindings(), { evaluationTime: w.now });
  if (!result.ok) return 'UNKNOWN';
  return result.tri ?? 'UNKNOWN';
}

/** `VALID` when every blocking check is TRUE; FALSE or UNKNOWN is `INVALID` (fail closed). */
function validationOutcome(w: Work, node: RuntimeNode): 'VALID' | 'INVALID' {
  const bindings = w.bindings();
  for (const check of node.checks ?? []) {
    if (!check.blocking) continue;
    const result = w.env.evaluator.evaluate(check.when, bindings, { evaluationTime: w.now });
    if (!result.ok || result.tri !== 'TRUE') return 'INVALID';
  }
  return 'VALID';
}

/** Blocks `step` with `reasons` (S13); `true` when anything changed. */
export function blockStep(w: Work, step: ExecStep, reasons: readonly BlockReason[]): boolean {
  const resumeState =
    step.state === 'BLOCKED' ? (step.blockReasons[0]?.resumeState ?? 'READY') : step.state;
  const blockReasons = reasons.map((r) => ({ ...r, resumeState }));
  if (step.state === 'BLOCKED') {
    if (JSON.stringify(step.blockReasons) === JSON.stringify(blockReasons)) return false;
    w.putStep({ ...step, blockReasons });
    return true;
  }
  const t = resolveStepTransition(step.state, 'SYSTEM_BLOCK', { blockReasonCount: reasons.length });
  if (!t.ok) return false;
  w.putStep({ ...step, state: 'BLOCKED', blockReasons }, reasons[0]?.code);
  return true;
}

function complete(w: Work, step: ExecStep, outcome: string | null): ExecStep | null {
  const t = resolveStepTransition(step.state, 'AUTO_ADVANCE', {
    nodeType: step.nodeType,
    systemGuardsPass: true,
  });
  if (!t.ok) return null;
  const done: ExecStep = {
    ...step,
    state: 'COMPLETED',
    outcome,
    completedAt: w.now,
    completionBasis: basisOf(w),
  };
  w.putStep(done, 'AUTO_ADVANCE');
  return done;
}

/** One auto-transition of a `READY` system step; `true` when anything changed. */
function autoAdvance(w: Work, step: ExecStep, node: RuntimeNode): boolean {
  if (node.type === 'end') return reachEnd(w, step, node);
  const unrouted = () =>
    blockStep(w, step, [
      blockReason('PREREQUISITE_INCOMPLETE', { refs: { stepIds: [step.stepId] } }),
    ]);
  if (node.decisionMode === 'DECISION_RULES') {
    const taken = w.run.takenRoutes[node.id];
    if (taken === undefined) return false; // waits for the next checkpoint's decision
    const edge = chooseEdge(w.ir, node, taken.route, () => 'FALSE');
    if (edge === null) return unrouted();
    const done = complete(w, step, taken.route);
    if (done !== null) arrive(w, edge, done);
    return done !== null;
  }
  const outcome = node.type === 'validation' ? validationOutcome(w, node) : null;
  const edge = chooseEdge(w.ir, node, outcome, (e) => guardTruth(w, e));
  if (edge === null) return unrouted();
  const done = complete(w, step, outcome ?? (edge.on === 'GUARD' ? null : edge.on));
  if (done !== null) arrive(w, edge, done);
  return done !== null;
}

/** Completion at an `end` (design §5.5.4): terminal, or `BLOCKED` with the reasons (E13). */
function reachEnd(w: Work, step: ExecStep, node: RuntimeNode): boolean {
  const view = { run: w.run, steps: w.steps, obligations: w.obligations, variables: w.variables };
  const result = evaluateCompletion(w.ir, view, node);
  if (!result.ok) return blockStep(w, step, result.reasons);
  let ready = step;
  if (step.state === 'BLOCKED') {
    ready = { ...step, state: 'READY', blockReasons: [] };
    w.putStep(ready, 'BLOCK_CLEARED');
  }
  const t = resolveExecutionTransition('RUNNING', 'END_REACHED', {
    endOutcome: node.endOutcome ?? 'SUCCESS',
    completionSatisfied: true,
    anyWaived: result.anyWaived,
  });
  if (!t.ok || t.to === 'DERIVED') return false;
  if (complete(w, ready, null) === null) return false;
  w.run = {
    ...w.run,
    state: t.to,
    terminal: { outcome: result.outcome, at: w.now, endStepId: step.stepId },
    completedAt: w.now,
    needsAdvance: false,
  };
  return true;
}

/** `LOCKED` steps no live token can reach become `SKIPPED` (S3, S10-DR-013). */
function skipDeadPaths(w: Work): boolean {
  let changed = false;
  for (const nodeId of [...deadNodes(w.ir, w.steps)].sort()) {
    const step = w.current(nodeId);
    if (step?.state !== 'LOCKED') continue;
    const skipReason = {
      kind: 'BRANCH_NOT_TAKEN' as const,
      ...(w.run.currentDecisionId === null ? {} : { decisionId: w.run.currentDecisionId }),
    };
    const t = resolveStepTransition('LOCKED', 'DEAD_PATH', { unreachable: true, skipReason });
    if (!t.ok) continue;
    w.putStep({ ...step, state: 'SKIPPED', skipReason }, 'BRANCH_NOT_TAKEN');
    changed = true;
  }
  return changed;
}

function requestAdvance(w: Work): void {
  if (w.run.needsAdvance) return;
  w.run = { ...w.run, needsAdvance: true };
  w.effects.push({ kind: 'REQUEST_ADVANCE' });
}

/** Runs auto-transitions to quiescence or until the budget runs out (S10-DR-082). */
export function settle(w: Work): void {
  for (;;) {
    if (isTerminalExecutionState(w.run.state) || w.run.state === 'PAUSED') return;
    if (w.run.blockReasons.length > 0) return;
    let progressed = skipDeadPaths(w);
    const due = w.steps
      .filter(
        (s) =>
          (s.state === 'READY' && SYSTEM_NODES.includes(s.nodeType)) ||
          (s.state === 'BLOCKED' && s.nodeType === 'end'),
      )
      .sort(byTokenAndNode);
    for (const candidate of due) {
      if (isTerminalExecutionState(w.run.state)) return;
      const step = w.step(candidate.stepId);
      const node = w.node(candidate.nodeId);
      if (step === undefined || node === undefined || step.state !== candidate.state) continue;
      if (w.auto >= w.env.maxAutoTransitions) {
        requestAdvance(w);
        return;
      }
      if (autoAdvance(w, step, node)) {
        w.auto += 1;
        progressed = true;
      }
    }
    if (!progressed) return;
  }
}
