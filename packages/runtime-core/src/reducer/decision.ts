import type { BlockReason, BlockReasonCode, RuntimeCheckpointKind } from '@procedureos/contracts';
import {
  CONTEXT_BLOCK_CODES,
  blockReason,
  mergeBlockReasons,
  withoutCodes,
} from '../blocks/reasons.js';
import { materializeObligations } from '../obligations/materialize.js';
import { isTerminalObligationStatus } from '../obligations/transitions.js';
import { resolveStepTransition } from '../machine/step.js';
import type { RuntimeRejection } from '../types/effects.js';
import type { DecisionApplication } from '../types/inputs.js';
import type { ExecObligation, ExecRun, StepId } from '../types/state.js';
import { reject } from './work.js';
import type { Work } from './work.js';

/*
 * Run-level inputs (T10-014, design §5.5.2): a committed checkpoint decision, a failed checkpoint
 * and a cleared run block (E2–E4). Applying a decision re-materializes obligations (sticky),
 * records the route for decision nodes not yet passed, flags route drift on passed ones, clears
 * context blocks and, on the first decision, puts the token on the entry node.
 */

const ref = (o: ExecObligation) => ({ obligationId: o.obligationId, key: o.key });

export function applyDecision(
  w: Work,
  decision: DecisionApplication,
  checkpointKind: RuntimeCheckpointKind,
): RuntimeRejection | null {
  const before = w.run;
  if (before.currentDecisionId === decision.decisionId) return null; // already applied
  const result = materializeObligations(
    w.ir,
    w.obligations,
    decision,
    w.nextObligationRevision,
    w.now,
    w.env.ids,
  );
  for (const o of result.obligations) {
    w.putObligation(o, o.status === 'REQUIRES_REVIEW' ? 'DECISION_INCOMPATIBLE' : 'ACTIVATED');
  }
  w.obligations = [...result.obligations];

  const decisionRevision = before.revisions.decision + 1;
  w.events.push({
    type: 'ObligationsEvaluated',
    data: {
      runId: before.runId,
      decisionId: decision.decisionId,
      decisionRevision,
      obligationRevision: result.changed ? w.nextObligationRevision : before.revisions.obligation,
      activated: result.obligations
        .filter((o) => o.activationState === 'ACTIVATED_BY_CURRENT_DECISION')
        .filter((o) => !isTerminalObligationStatus(o.status))
        .map(ref),
      notReactivated: result.obligations
        .filter((o) => o.activationState === 'NOT_ACTIVATED_BY_CURRENT_DECISION')
        .filter((o) => !isTerminalObligationStatus(o.status))
        .map(ref),
      requiresReview: result.obligations
        .filter((o) => o.reviewRequired?.decisionId === decision.decisionId)
        .map(ref),
    },
  });
  if (before.currentDecisionId !== null) {
    w.events.push({
      type: 'DecisionSuperseded',
      data: {
        runId: before.runId,
        oldDecisionId: before.currentDecisionId,
        newDecisionId: decision.decisionId,
        oldRevision: before.revisions.decision,
        newRevision: decisionRevision,
        checkpointKind,
      },
    });
  }

  const takenRoutes: Record<string, ExecRun['takenRoutes'][string]> = { ...before.takenRoutes };
  const drifted: StepId[] = [];
  for (const nodeId of w.ir.rules?.evaluatedAt ?? []) {
    const step = w.current(nodeId);
    if (step?.state === 'COMPLETED') {
      // A review or hold route re-evaluates by design: a new decision there is not drift.
      if (step.outcome !== decision.route && proceeds(w, step.outcome)) drifted.push(step.stepId);
      continue;
    }
    takenRoutes[nodeId] = { route: decision.route, decisionId: decision.decisionId };
  }
  let blockReasons: BlockReason[] = withoutCodes(before.blockReasons, CONTEXT_BLOCK_CODES);
  if (drifted.length > 0) {
    // Route drift needs an authorized disposition (design §5.5.6); R1 holds the run.
    blockReasons = mergeBlockReasons(blockReasons, [
      blockReason('PREREQUISITE_INCOMPLETE', {
        nextAction: 'RESOLVE_OBLIGATION_REVIEW',
        refs: { stepIds: drifted },
      }),
    ]);
  }
  const snapshotChanged =
    decision.snapshotId !== null && decision.snapshotId !== before.currentSnapshotId;
  w.run = {
    ...before,
    state: before.state === 'READY' || before.state === 'BLOCKED' ? 'RUNNING' : before.state,
    currentDecisionId: decision.decisionId,
    currentSnapshotId: decision.snapshotId ?? before.currentSnapshotId,
    revisions: {
      ...before.revisions,
      decision: decisionRevision,
      context: before.revisions.context + (snapshotChanged ? 1 : 0),
    },
    takenRoutes,
    blockReasons,
  };
  startGraph(w);
  return null;
}

/** Whether `route` is a `PROCEED` route of the rule set (unknown routes count as proceeding). */
function proceeds(w: Work, route: string | null): boolean {
  const rules = w.ir.rules;
  if (rules === null || route === null) return true;
  const outcomes = [
    ...rules.rules.flatMap((r) => (r.onUnknown === null ? [r.onTrue] : [r.onTrue, r.onUnknown])),
    rules.otherwise,
  ];
  const routeClass = outcomes.find((o) => o.route === route)?.routeClass ?? 'PROCEED';
  return routeClass === 'PROCEED';
}

/** The first decision puts the token on the entry node (S2). */
function startGraph(w: Work): void {
  if (w.steps.some((s) => s.state !== 'LOCKED')) return;
  const entry = w.current(w.ir.entry);
  if (entry === undefined) return;
  const t = resolveStepTransition('LOCKED', 'TOKEN_ARRIVED', { prerequisitesBlocking: false });
  if (!t.ok) return;
  w.putStep(
    {
      ...entry,
      state: 'READY',
      readyAt: w.now,
      activatedByDecisionId: w.run.currentDecisionId,
    },
    'TOKEN_ARRIVED',
  );
  w.run = { ...w.run, startedAt: w.run.startedAt ?? w.now };
}

/** A checkpoint failed or the scope is unresolved (E3, or a run-level block while running). */
export function runBlocked(w: Work, reasons: readonly BlockReason[]): RuntimeRejection | null {
  if (reasons.length === 0) return reject('VALIDATION_FAILED');
  w.run = {
    ...w.run,
    state: w.run.state === 'READY' ? 'BLOCKED' : w.run.state,
    blockReasons: mergeBlockReasons(w.run.blockReasons, reasons),
  };
  return null;
}

/**
 * A checkpoint cleared run-level codes (E4); a run with no decision yet waits in `READY`. A
 * procedure without decision rules has no decision to wait for (`NOT_APPLICABLE`, S10-DR-008):
 * its first clear checkpoint starts the graph.
 */
export function runBlockCleared(
  w: Work,
  codes: readonly BlockReasonCode[],
): RuntimeRejection | null {
  const blockReasons = withoutCodes(w.run.blockReasons, codes);
  const unstarted = w.run.currentDecisionId === null && w.run.state === 'BLOCKED';
  w.run = {
    ...w.run,
    blockReasons,
    state: unstarted && blockReasons.length === 0 ? 'READY' : w.run.state,
  };
  if (w.ir.rules === null && w.run.state === 'READY' && blockReasons.length === 0) {
    w.run = { ...w.run, state: 'RUNNING' };
    startGraph(w);
  }
  return null;
}
