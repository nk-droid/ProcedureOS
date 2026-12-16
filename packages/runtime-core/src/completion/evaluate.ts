import type { BlockReason, ExecutionState, ExecutionTerminalOutcome } from '@procedureos/contracts';
import { blockReason } from '../blocks/reasons.js';
import { isTerminalStepState } from '../machine/step.js';
import { isTerminalObligationStatus } from '../obligations/transitions.js';
import type { RuntimeIr, RuntimeNode } from '../types/ir-view.js';
import type { ExecObligation, ExecState } from '../types/state.js';

/*
 * Completion at an `end` node (T10-013, design §5.5.4, CDR-010, QLF-013). Every materialized
 * instance is applicable (sticky; never filtered by UI visibility or Jira data): an active
 * execution gate or an obligation under review blocks, a qualification condition needs its
 * handoff when the IR asks for it, and the final decision must be acknowledged when required. A
 * waived obligation or step completes the run `COMPLETED_WITH_EXCEPTION` (S10-DR-015).
 */

export type CompletionResult =
  | {
      readonly ok: true;
      readonly state: Extract<ExecutionState, 'COMPLETED' | 'COMPLETED_WITH_EXCEPTION' | 'FAILED'>;
      readonly outcome: ExecutionTerminalOutcome;
      readonly anyWaived: boolean;
    }
  | { readonly ok: false; readonly reasons: readonly BlockReason[] };

/** The block reason for an `ACTIVE` execution gate (design §5.6). */
export function activeGateReason(o: ExecObligation): BlockReason {
  const refs = { obligationIds: [o.obligationId] };
  if (o.evidenceContractRef !== null) return blockReason('EVIDENCE_MISSING', { refs });
  if (o.approvalRoleKey !== null) {
    return blockReason('APPROVAL_PENDING', { refs, responsibleRoleKey: o.approvalRoleKey });
  }
  return blockReason('PREREQUISITE_INCOMPLETE', { refs });
}

/** Why `obligations` keep the run from completing, merged one reason per code. */
export function obligationBlocks(
  ir: Pick<RuntimeIr, 'completion'>,
  obligations: readonly ExecObligation[],
): BlockReason[] {
  const reasons = new Map<string, BlockReason>();
  const add = (reason: BlockReason) => {
    const seen = reasons.get(reason.code);
    const ids = [...(seen?.refs.obligationIds ?? []), ...(reason.refs.obligationIds ?? [])];
    reasons.set(reason.code, { ...reason, refs: { ...reason.refs, obligationIds: ids } });
  };
  for (const o of obligations) {
    if (isTerminalObligationStatus(o.status)) continue;
    if (o.lifecycle === 'EXECUTION_GATE' && o.status === 'ACTIVE') add(activeGateReason(o));
    if (o.status === 'REQUIRES_REVIEW') {
      add(blockReason('OBLIGATION_REQUIRES_REVIEW', { refs: { obligationIds: [o.obligationId] } }));
    }
    if (
      o.lifecycle === 'QUALIFICATION_CONDITION' &&
      ir.completion.requireLinkedOngoingConditions &&
      !o.trackedOnQualification
    ) {
      add(blockReason('PREREQUISITE_INCOMPLETE', { refs: { obligationIds: [o.obligationId] } }));
    }
  }
  return [...reasons.values()];
}

export function evaluateCompletion(
  ir: RuntimeIr,
  state: ExecState,
  end: RuntimeNode,
): CompletionResult {
  const reasons: BlockReason[] = [];
  const live = state.steps.filter(
    (s) => s.nodeId !== end.id && s.state !== 'LOCKED' && !isTerminalStepState(s.state),
  );
  if (live.length > 0) {
    reasons.push(
      blockReason('PREREQUISITE_INCOMPLETE', { refs: { stepIds: live.map((s) => s.stepId) } }),
    );
  }
  // Gates and the final decision guard a successful end only: an exception or failure end grants
  // nothing (`exceptionGrantsQualification: false`), and its open obligations stay open.
  if ((end.endOutcome ?? 'SUCCESS') === 'SUCCESS') {
    reasons.push(...obligationBlocks(ir, state.obligations));
    if (ir.completion.requireFinalDecisionAcknowledgment && state.run.finalDecisionAck === null) {
      reasons.push(blockReason('EXTERNAL_PENDING'));
    }
  }
  if (reasons.length > 0) return { ok: false, reasons };
  const anyWaived =
    state.obligations.some((o) => o.status === 'WAIVED') ||
    state.steps.some((s) => s.state === 'WAIVED');
  const outcome = end.endOutcome ?? 'SUCCESS';
  if (outcome === 'FAILURE') return { ok: true, state: 'FAILED', outcome: 'FAILURE', anyWaived };
  if (outcome === 'EXCEPTION' || anyWaived) {
    return { ok: true, state: 'COMPLETED_WITH_EXCEPTION', outcome: 'EXCEPTION', anyWaived };
  }
  return { ok: true, state: 'COMPLETED', outcome: 'SUCCESS', anyWaived };
}
