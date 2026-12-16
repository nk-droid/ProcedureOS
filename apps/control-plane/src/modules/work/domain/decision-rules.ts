import type { ApprovalOutcome, HumanStepView } from '@procedureos/contracts';
import type { ApprovalPolicy } from '@procedureos/contracts/work';
import { aggregate } from './approval-aggregate.js';
import type { AggregateRecord, Compat } from './approval-aggregate.js';
import type { HumanIrContext } from './ir-types.js';

/*
 * The pure rules `decideApproval` applies around authorization (S11 design §5.4; S11-DR-021,
 * S11-DR-022, S11-DR-028, S11-DR-032, S11-DR-045).
 */

/** A payload field the node's policy refuses: `VALIDATION_FAILED` with a `CUSTOM:` code. */
export type OutcomeError = {
  readonly field: 'outcome' | 'comment';
  readonly code: 'OUTCOME_NOT_PERMITTED' | 'COMMENT_REQUIRED';
};

/** The outcome must be one the node offers; some outcomes need a comment. */
export function outcomeErrors(
  policy: Pick<ApprovalPolicy, 'outcomes' | 'commentRequiredFor'>,
  decision: { readonly outcome: ApprovalOutcome; readonly comment?: string | undefined },
): OutcomeError[] {
  if (!policy.outcomes.includes(decision.outcome)) {
    return [{ field: 'outcome', code: 'OUTCOME_NOT_PERMITTED' }];
  }
  if (policy.commentRequiredFor.includes(decision.outcome) && decision.comment === undefined) {
    return [{ field: 'comment', code: 'COMMENT_REQUIRED' }];
  }
  return [];
}

/** Step states in which an approval can still be decided; S10 checks the rest in its assertion. */
const CLOSED_STEP_STATES: ReadonlySet<HumanStepView['state']> = new Set([
  'LOCKED',
  'COMPLETED',
  'SKIPPED',
  'WAIVED',
  'FAILED',
  'CANCELLED',
]);

/** Why the actor cannot decide now (`STEP_NOT_ACTIONABLE`), or `null` when the slot is open. */
export type NotActionable = 'STEP_CLOSED' | 'ALREADY_DECIDED' | 'NODE_RESOLVED';

/**
 * Whether `actor` may still decide the step: the actor has no live decision on this attempt (one
 * that counts, or one at the current decision revision: S11-DR-028), the step is open, and the
 * node is not resolved (S11-DR-032). `ALREADY_DECIDED` comes first because a SINGLE decision also
 * closes the step (S11-AC-023). A decision superseded by a newer decision revision does not block
 * a re-decision (S11-AC-030).
 */
export function notActionable(input: {
  readonly step: Pick<HumanStepView, 'state' | 'stepId' | 'run'>;
  readonly policy: ApprovalPolicy;
  readonly records: readonly AggregateRecord[];
  readonly compat: Compat;
  readonly actor: string;
  readonly decisionRevision: number;
}): NotActionable | null {
  const state = aggregate(input.policy, input.records, input.compat, input.step.stepId);
  const superseded = new Set(
    state.notCounted
      .filter((n) => n.state === 'SUPERSEDED_REQUIRES_REVIEW' || n.state === 'WITHDRAWN')
      .map((n) => n.approvalRecordId as string),
  );
  const own = input.records.filter(
    (r) =>
      r.stepId === input.step.stepId &&
      r.recordKind === 'DECISION' &&
      r.actorAccountId === input.actor &&
      (!superseded.has(r.id) || r.decisionRevision === input.decisionRevision),
  );
  if (own.length > 0) return 'ALREADY_DECIDED';
  if (CLOSED_STEP_STATES.has(input.step.state)) return 'STEP_CLOSED';
  return state.resolved ? 'NODE_RESOLVED' : null;
}

const CONTROLLED_APPROVAL = 'CONTROLLED_APPROVAL';

/**
 * Whether the IR asks for a `CONTROLLED_APPROVAL` revalidation before this node's decision
 * (S11-DR-045): the node's own `checkpoint`, or an IR checkpoint entry that lists the node or
 * lists none.
 */
export function controlledApprovalCheckpoint(ctx: HumanIrContext, nodeId: string): boolean {
  if (ctx.node?.checkpoint?.toUpperCase() === CONTROLLED_APPROVAL) return true;
  return (ctx.checkpoints ?? []).some(
    (c) =>
      c.kind.toUpperCase() === CONTROLLED_APPROVAL &&
      (c.nodes.length === 0 || c.nodes.includes(nodeId)),
  );
}
