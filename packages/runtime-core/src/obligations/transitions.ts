import { OBLIGATION_TERMINAL_STATUSES } from '@procedureos/contracts';
import type { ErrorCode, ObligationStatus } from '@procedureos/contracts';
import type { ExecObligation } from '../types/state.js';

/*
 * The obligation status machine (T10-007, design §5.3, S10-DR-040–046/049) as data. `WAIVED`,
 * `RETIRED` and `TRANSFERRED` are terminal. Work completion (a step, an approval or the evidence
 * gate) satisfies only `EXECUTION_GATE` obligations: a `QUALIFICATION_CONDITION` stays `ACTIVE`
 * and is tracked on the qualification (S10-DR-049). `TRANSFERRED` happens only while applying a
 * migration; `BREACHED` only to a qualification condition.
 */

export type ObligationTrigger =
  /** The linked step completed, an approval APPROVEd, or the evidence gate was `SATISFIED`. */
  | 'WORK_SATISFIED'
  | 'WAIVER_APPROVED'
  | 'DISPOSITION_RETIRE'
  | 'MIGRATION_APPLY'
  | 'CONDITION_BREACHED'
  | 'DECISION_INCOMPATIBLE'
  | 'EVIDENCE_INVALIDATED'
  | 'ACCEPT_PRIOR_SATISFACTION'
  | 'REOPEN_WORK';

/** What a guard may need beyond the obligation row. */
export type ObligationTransitionContext = {
  /** The input is a migration application (S10-DR-046). */
  readonly migration?: boolean;
};

type Guard = (
  o: ExecObligation,
  ctx: ObligationTransitionContext,
) => { readonly code: ErrorCode; readonly detail: string } | null;

export type ObligationTransition = {
  readonly from: readonly ObligationStatus[];
  readonly to: ObligationStatus;
  readonly triggers: readonly ObligationTrigger[];
  readonly guard?: Guard;
};

const gateOnly: Guard = (o) =>
  o.lifecycle === 'EXECUTION_GATE'
    ? null
    : { code: 'PRECONDITION_FAILED', detail: 'CUSTOM:QUALIFICATION_CONDITION_TRACKED' };
const waivable: Guard = (o) =>
  o.waivable ? null : { code: 'WAIVER_NOT_PERMITTED', detail: 'CUSTOM:OBLIGATION_NOT_WAIVABLE' };
const notCurrentlyActivated: Guard = (o) =>
  o.activationState === 'NOT_ACTIVATED_BY_CURRENT_DECISION'
    ? null
    : { code: 'PRECONDITION_FAILED', detail: 'CUSTOM:ACTIVATED_BY_CURRENT_DECISION' };
const migrationOnly: Guard = (_o, ctx) =>
  ctx.migration === true ? null : { code: 'PRECONDITION_FAILED', detail: 'CUSTOM:MIGRATION_ONLY' };
const conditionOnly: Guard = (o) =>
  o.lifecycle === 'QUALIFICATION_CONDITION'
    ? null
    : { code: 'PRECONDITION_FAILED', detail: 'CUSTOM:BREACH_REQUIRES_CONDITION' };
const reusable: Guard = (o) =>
  o.reusePolicy !== 'NEVER' && (o.reviewRequired?.priorSatisfied ?? null) !== null
    ? null
    : { code: 'PRECONDITION_FAILED', detail: 'CUSTOM:PRIOR_SATISFACTION_NOT_REUSABLE' };

export const OBLIGATION_TRANSITIONS: readonly ObligationTransition[] = [
  { from: ['ACTIVE'], to: 'SATISFIED', triggers: ['WORK_SATISFIED'], guard: gateOnly },
  {
    from: ['ACTIVE', 'REQUIRES_REVIEW'],
    to: 'WAIVED',
    triggers: ['WAIVER_APPROVED'],
    guard: waivable,
  },
  {
    from: ['ACTIVE', 'REQUIRES_REVIEW'],
    to: 'RETIRED',
    triggers: ['DISPOSITION_RETIRE'],
    guard: notCurrentlyActivated,
  },
  {
    from: ['ACTIVE', 'SATISFIED', 'REQUIRES_REVIEW'],
    to: 'TRANSFERRED',
    triggers: ['MIGRATION_APPLY'],
    guard: migrationOnly,
  },
  { from: ['ACTIVE'], to: 'BREACHED', triggers: ['CONDITION_BREACHED'], guard: conditionOnly },
  {
    from: ['SATISFIED'],
    to: 'REQUIRES_REVIEW',
    triggers: ['DECISION_INCOMPATIBLE', 'EVIDENCE_INVALIDATED'],
  },
  { from: ['REQUIRES_REVIEW'], to: 'SATISFIED', triggers: ['WORK_SATISFIED'], guard: gateOnly },
  {
    from: ['REQUIRES_REVIEW'],
    to: 'SATISFIED',
    triggers: ['ACCEPT_PRIOR_SATISFACTION'],
    guard: reusable,
  },
  { from: ['REQUIRES_REVIEW'], to: 'ACTIVE', triggers: ['REOPEN_WORK'] },
  { from: ['BREACHED'], to: 'RETIRED', triggers: ['DISPOSITION_RETIRE'], guard: conditionOnly },
];

export type ObligationTransitionCheck =
  | { readonly ok: true }
  | { readonly ok: false; readonly code: ErrorCode; readonly detail?: string };

export function isTerminalObligationStatus(status: ObligationStatus): boolean {
  return (OBLIGATION_TERMINAL_STATUSES as readonly string[]).includes(status);
}

/** Whether `trigger` may move `o` to `to`; anything not in the table is `PRECONDITION_FAILED`. */
export function assertObligationTransition(
  o: ExecObligation,
  to: ObligationStatus,
  trigger: ObligationTrigger,
  ctx: ObligationTransitionContext = {},
): ObligationTransitionCheck {
  const rows = OBLIGATION_TRANSITIONS.filter(
    (row) => row.to === to && row.triggers.includes(trigger) && row.from.includes(o.status),
  );
  if (rows.length === 0) {
    return { ok: false, code: 'PRECONDITION_FAILED', detail: 'CUSTOM:OBLIGATION_TRANSITION' };
  }
  let failure: ObligationTransitionCheck | null = null;
  for (const row of rows) {
    const refused = row.guard?.(o, ctx) ?? null;
    if (refused === null) return { ok: true };
    failure ??= { ok: false, ...refused };
  }
  return failure ?? { ok: false, code: 'PRECONDITION_FAILED' };
}
