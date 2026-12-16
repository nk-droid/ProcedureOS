import { EXECUTION_TERMINAL_STATES } from '@procedureos/contracts';
import type { ExecutionState } from '@procedureos/contracts';
import { PASS, all, need } from './guards.js';
import type { GuardFailure, GuardOutcome } from './guards.js';

/*
 * The execution state machine (S10 design §5.1, S10-DR-010) as data. `to: 'DERIVED'` means the
 * new state comes from `deriveExecutionState`. Any transition not in the table is rejected with
 * `EXECUTION_NOT_ACTIONABLE` (P5).
 */

export type ExecutionTrigger =
  | 'START_EXECUTION'
  | 'CHECKPOINT_COMMITTED'
  | 'CHECKPOINT_FAILED'
  | 'RUN_BLOCK_CLEARED'
  | 'STEP_CHANGED'
  | 'PAUSE'
  | 'RESUME'
  | 'CANCEL'
  | 'TERMINATE'
  | 'END_REACHED'
  | 'START_FROM_DRAFT'
  | 'DISCARD_DRAFT';

/** Facts the shell gathers for an execution transition. Unset facts a guard needs fail closed. */
export type ExecutionGuardFacts = {
  /** The caller holds the row's permission (`execution.start`, `.manage` or `.terminate`). */
  readonly authorized?: boolean;
  readonly inputsValid?: boolean;
  readonly eligibleVersion?: boolean;
  /** An `EXECUTION_START` hold is active (S10-DR-005). */
  readonly startHoldActive?: boolean;
  /** The run carries a run-level block reason after this unit. */
  readonly runLevelBlock?: boolean;
  readonly reason?: string;
  /** For a run paused by a disposition: the resume names a later disposition or reason (E7). */
  readonly resumeJustified?: boolean;
  readonly endOutcome?: 'SUCCESS' | 'EXCEPTION' | 'FAILURE';
  readonly completionSatisfied?: boolean;
  /** Any applicable obligation or step ended `WAIVED` (S10-DR-015). */
  readonly anyWaived?: boolean;
};

export type ExecutionTransition = {
  readonly id: `E${number}`;
  /** `null`: the run does not exist yet. */
  readonly from: readonly ExecutionState[] | null;
  readonly triggers: readonly ExecutionTrigger[];
  readonly to: ExecutionState | 'DERIVED';
  readonly release: 'R1' | 'R2';
  readonly guard: (facts: ExecutionGuardFacts) => GuardOutcome;
};

const NON_TERMINAL: readonly ExecutionState[] = [
  'DRAFT',
  'READY',
  'RUNNING',
  'WAITING',
  'BLOCKED',
  'PAUSED',
];
const ACTIVE: readonly ExecutionState[] = ['RUNNING', 'WAITING'];

const reasonGiven = (f: ExecutionGuardFacts, min = 1): GuardFailure | null =>
  need(f.reason === undefined ? undefined : f.reason.trim().length >= min, 'VALIDATION_FAILED');

const endIs = (f: ExecutionGuardFacts, outcome: 'SUCCESS' | 'EXCEPTION' | 'FAILURE') =>
  f.endOutcome === undefined ? undefined : f.endOutcome === outcome;

export const EXECUTION_TRANSITIONS: readonly ExecutionTransition[] = [
  {
    id: 'E1',
    from: null,
    triggers: ['START_EXECUTION'],
    to: 'READY',
    release: 'R1',
    guard: (f) =>
      all(
        need(f.authorized, 'FORBIDDEN'),
        need(f.inputsValid, 'VALIDATION_FAILED'),
        need(f.eligibleVersion, 'NO_ELIGIBLE_VERSION'),
        need(f.startHoldActive === undefined ? undefined : !f.startHoldActive, 'HOLD_ACTIVE'),
      ),
  },
  {
    id: 'E2',
    from: ['READY'],
    triggers: ['CHECKPOINT_COMMITTED'],
    to: 'DERIVED',
    release: 'R1',
    guard: (f) =>
      all(
        need(f.runLevelBlock === undefined ? undefined : !f.runLevelBlock, 'PRECONDITION_FAILED'),
      ),
  },
  {
    id: 'E3',
    from: ['READY'],
    triggers: ['CHECKPOINT_FAILED'],
    to: 'BLOCKED',
    release: 'R1',
    guard: () => PASS,
  },
  {
    id: 'E4',
    from: ['BLOCKED'],
    triggers: ['CHECKPOINT_COMMITTED', 'RUN_BLOCK_CLEARED'],
    to: 'DERIVED',
    release: 'R1',
    guard: (f) =>
      all(
        need(f.runLevelBlock === undefined ? undefined : !f.runLevelBlock, 'PRECONDITION_FAILED'),
      ),
  },
  {
    id: 'E5',
    from: ['RUNNING', 'WAITING', 'BLOCKED'],
    triggers: ['STEP_CHANGED'],
    to: 'DERIVED',
    release: 'R1',
    guard: () => PASS,
  },
  {
    id: 'E6',
    from: ['READY', 'RUNNING', 'WAITING', 'BLOCKED'],
    triggers: ['PAUSE'],
    to: 'PAUSED',
    release: 'R1',
    guard: (f) => all(need(f.authorized, 'FORBIDDEN'), reasonGiven(f)),
  },
  {
    id: 'E7',
    from: ['PAUSED'],
    triggers: ['RESUME'],
    to: 'DERIVED',
    release: 'R1',
    guard: (f) =>
      all(
        need(f.authorized, 'FORBIDDEN'),
        reasonGiven(f),
        need(f.resumeJustified, 'PRECONDITION_FAILED'),
      ),
  },
  {
    id: 'E8',
    from: NON_TERMINAL,
    triggers: ['CANCEL'],
    to: 'CANCELLED',
    release: 'R1',
    guard: (f) => all(need(f.authorized, 'FORBIDDEN'), reasonGiven(f)),
  },
  {
    id: 'E9',
    from: NON_TERMINAL,
    triggers: ['TERMINATE'],
    to: 'TERMINATED',
    release: 'R2',
    guard: (f) => all(need(f.authorized, 'FORBIDDEN'), reasonGiven(f, 20)),
  },
  {
    id: 'E10',
    from: ACTIVE,
    triggers: ['END_REACHED'],
    to: 'COMPLETED',
    release: 'R1',
    guard: (f) =>
      all(
        need(endIs(f, 'SUCCESS'), 'PRECONDITION_FAILED'),
        need(f.completionSatisfied, 'OBLIGATION_UNSATISFIED'),
        need(f.anyWaived === undefined ? undefined : !f.anyWaived, 'PRECONDITION_FAILED'),
      ),
  },
  {
    id: 'E11',
    from: ACTIVE,
    triggers: ['END_REACHED'],
    to: 'COMPLETED_WITH_EXCEPTION',
    release: 'R1',
    guard: (f) =>
      all(
        need(
          f.endOutcome === undefined || f.anyWaived === undefined
            ? undefined
            : f.endOutcome === 'EXCEPTION' || (f.endOutcome === 'SUCCESS' && f.anyWaived),
          'PRECONDITION_FAILED',
        ),
        need(f.completionSatisfied, 'OBLIGATION_UNSATISFIED'),
      ),
  },
  {
    id: 'E12',
    from: ACTIVE,
    triggers: ['END_REACHED'],
    to: 'FAILED',
    release: 'R1',
    guard: (f) => all(need(endIs(f, 'FAILURE'), 'PRECONDITION_FAILED')),
  },
  {
    id: 'E13',
    from: ACTIVE,
    triggers: ['END_REACHED'],
    to: 'BLOCKED',
    release: 'R1',
    guard: (f) =>
      all(
        need(
          f.endOutcome === undefined ? undefined : f.endOutcome !== 'FAILURE',
          'PRECONDITION_FAILED',
        ),
        need(
          f.completionSatisfied === undefined ? undefined : !f.completionSatisfied,
          'PRECONDITION_FAILED',
        ),
      ),
  },
  {
    id: 'E14',
    from: ['DRAFT'],
    triggers: ['START_FROM_DRAFT'],
    to: 'READY',
    release: 'R2',
    guard: (f) =>
      all(
        need(f.authorized, 'FORBIDDEN'),
        need(f.inputsValid, 'VALIDATION_FAILED'),
        need(f.eligibleVersion, 'NO_ELIGIBLE_VERSION'),
        need(f.startHoldActive === undefined ? undefined : !f.startHoldActive, 'HOLD_ACTIVE'),
      ),
  },
  {
    id: 'E15',
    from: ['DRAFT'],
    triggers: ['DISCARD_DRAFT'],
    to: 'CANCELLED',
    release: 'R2',
    guard: (f) => all(need(f.authorized, 'FORBIDDEN')),
  },
];

export function isTerminalExecutionState(state: ExecutionState): boolean {
  return (EXECUTION_TERMINAL_STATES as readonly string[]).includes(state);
}

export type TransitionResolution<Row, To> =
  | { readonly ok: true; readonly transition: Row; readonly to: To }
  | ({ readonly ok: false } & GuardFailure);

/**
 * Finds the transition for `trigger` from `from` (`null` for a run not yet created). Rows that
 * match are tried in table order; the first whose guard passes wins. No matching row is
 * `EXECUTION_NOT_ACTIONABLE`; failing guards report the highest-precedence failure.
 */
export function resolveExecutionTransition(
  from: ExecutionState | null,
  trigger: ExecutionTrigger,
  facts: ExecutionGuardFacts,
): TransitionResolution<ExecutionTransition, ExecutionState | 'DERIVED'> {
  const rows = EXECUTION_TRANSITIONS.filter(
    (row) =>
      row.triggers.includes(trigger) &&
      (row.from === null ? from === null : from !== null && row.from.includes(from)),
  );
  if (rows.length === 0) return { ok: false, code: 'EXECUTION_NOT_ACTIONABLE' };
  const failures: GuardFailure[] = [];
  for (const row of rows) {
    const outcome = row.guard(facts);
    if (outcome.ok) return { ok: true, transition: row, to: row.to };
    failures.push(outcome);
  }
  const best = all(...failures);
  return best.ok ? { ok: false, code: 'INTERNAL_ERROR' } : best;
}
