import { RUNTIME_DETAIL_CODES, STEP_TERMINAL_STATES } from '@procedureos/contracts';
import type {
  ErrorCode,
  ExecutionState,
  HumanActivationResult,
  NodeType,
  ObligationStatus,
  StepSkipReason,
  StepState,
} from '@procedureos/contracts';
import type { TransitionResolution } from './execution.js';
import { isTerminalExecutionState } from './execution.js';
import { GUARD_FACT_MISSING, PASS, all, need } from './guards.js';
import type { GuardFailure, GuardOutcome } from './guards.js';

/*
 * The step state machine (S10 design §5.2, S10-DR-011) as data. `to: 'RESUME'` returns to the
 * state stored on the block reason; `to: 'UNCHANGED'` keeps the old attempt and creates a new
 * attempt row (S19). Any other requested transition is `STEP_NOT_ACTIONABLE`, and a rejected
 * command never changes step state.
 */

export type StepTrigger =
  | 'CREATE'
  | 'TOKEN_ARRIVED'
  | 'DEAD_PATH'
  | 'ACTIVATED'
  | 'START_STEP'
  | 'COMPLETE_STEP'
  | 'APPROVAL_OUTCOME'
  | 'INTENT_RECORDED'
  | 'ACTION_SUCCEEDED'
  | 'ACTION_FAILED_PERMANENT'
  | 'ACTION_RETRYABLE'
  | 'SYSTEM_BLOCK'
  | 'BLOCK_CLEARED'
  | 'ALL_OBLIGATIONS_WAIVED'
  | 'CANCEL'
  | 'AUTO_ADVANCE'
  | 'VALIDATION_FALSE'
  | 'REWORK';

/** Triggers that come from a user command (startStep, completeStep, approval outcome). */
export const STEP_COMMAND_TRIGGERS: readonly StepTrigger[] = [
  'START_STEP',
  'COMPLETE_STEP',
  'APPROVAL_OUTCOME',
];

export type EvidenceGateSummary =
  'SATISFIED' | 'EVIDENCE_MISSING' | 'EVIDENCE_NOT_ACCEPTED' | 'OBLIGATION_REQUIRES_REVIEW';

/** Facts the shell gathers for a step transition. Unset facts a guard needs fail closed. */
export type StepGuardFacts = {
  readonly nodeType?: NodeType;
  /** The run's state; required for command triggers (S10-DR-091). */
  readonly runState?: ExecutionState;
  /** `requiresObligations` not yet satisfied (S2). */
  readonly prerequisitesBlocking?: boolean;
  /** No live token or pending node reaches the step (S3). */
  readonly unreachable?: boolean;
  readonly skipReason?: StepSkipReason | null;
  readonly activation?: HumanActivationResult['status'];
  readonly actor?: { readonly allowed: boolean; readonly code?: ErrorCode };
  readonly stepRevisionCurrent?: boolean;
  /** Only for steps whose completion carries expected decision/obligation revisions. */
  readonly decisionRevisionsCurrent?: boolean;
  /** The node has a `controlledAction`: S11/S13 complete it, not `completeStep` (E16). */
  readonly decisionBound?: boolean;
  readonly inputsValid?: boolean;
  /** An active hold blocks this completion (S10-DR-068). */
  readonly holdsBlocking?: boolean;
  readonly evidence?: EvidenceGateSummary;
  readonly clearanceCurrent?: boolean;
  readonly approvalOutcome?: string;
  readonly withinRetryBudget?: boolean;
  readonly blockReasonCount?: number;
  readonly resumeState?: StepState | null;
  /** The obligations the step exists to satisfy (S15). */
  readonly linkedObligations?: readonly {
    readonly status: ObligationStatus;
    readonly waivable: boolean;
  }[];
  readonly systemGuardsPass?: boolean;
  readonly hasFailureEdge?: boolean;
};

export type StepTransition = {
  readonly id: `S${number}`;
  /** `null`: the step row does not exist yet. */
  readonly from: readonly StepState[] | null;
  readonly trigger: StepTrigger;
  readonly to: StepState | 'RESUME' | 'UNCHANGED';
  /** Node types the row applies to; absent means any. Other node types never match the row. */
  readonly nodeTypes?: readonly NodeType[];
  readonly guard: (facts: StepGuardFacts) => GuardOutcome;
};

const NON_TERMINAL: readonly StepState[] = [
  'LOCKED',
  'READY',
  'ASSIGNED',
  'IN_PROGRESS',
  'WAITING_APPROVAL',
  'WAITING_EXTERNAL',
  'BLOCKED',
];
/** States a blocked step may return to (S14). */
const ACTIONABLE: readonly StepState[] = ['READY', 'ASSIGNED', 'IN_PROGRESS', 'WAITING_APPROVAL'];
const HUMAN_ASSIGNABLE: readonly NodeType[] = ['human_task', 'evidence_collection'];
const SYSTEM_NODES: readonly NodeType[] = [
  'start',
  'decision',
  'validation',
  'parallel_split',
  'parallel_join',
  'end',
];
const EXTERNAL_NODES: readonly NodeType[] = ['service_action', 'compensation'];
const APPROVAL_OUTCOMES: readonly string[] = ['APPROVE', 'REJECT', 'REQUEST_CHANGES'];

const actorAllowed = (f: StepGuardFacts): GuardFailure | null =>
  f.actor === undefined
    ? need(undefined, 'FORBIDDEN')
    : f.actor.allowed
      ? null
      : { code: f.actor.code ?? 'FORBIDDEN' };

const evidenceOk = (f: StepGuardFacts): GuardFailure | null => {
  if (f.evidence === undefined) return need(undefined, 'EVIDENCE_NOT_ACCEPTED');
  if (f.evidence === 'SATISFIED') return null;
  if (f.evidence === 'OBLIGATION_REQUIRES_REVIEW') return { code: 'OBLIGATION_UNSATISFIED' };
  return { code: 'EVIDENCE_NOT_ACCEPTED' };
};

const not = (value: boolean | undefined) => (value === undefined ? undefined : !value);

export const STEP_TRANSITIONS: readonly StepTransition[] = [
  { id: 'S1', from: null, trigger: 'CREATE', to: 'LOCKED', guard: () => PASS },
  {
    id: 'S2',
    from: ['LOCKED'],
    trigger: 'TOKEN_ARRIVED',
    to: 'READY',
    guard: (f) => all(need(not(f.prerequisitesBlocking), 'PRECONDITION_FAILED')),
  },
  {
    id: 'S3',
    from: ['LOCKED'],
    trigger: 'DEAD_PATH',
    to: 'SKIPPED',
    guard: (f) =>
      all(
        need(f.unreachable, 'PRECONDITION_FAILED'),
        need(f.skipReason === undefined ? undefined : f.skipReason !== null, 'PRECONDITION_FAILED'),
      ),
  },
  {
    id: 'S4',
    from: ['READY'],
    trigger: 'ACTIVATED',
    to: 'ASSIGNED',
    nodeTypes: HUMAN_ASSIGNABLE,
    guard: (f) =>
      all(
        need(
          f.activation === undefined
            ? undefined
            : f.activation === 'ASSIGNED' || f.activation === 'POOL_OPEN',
          'PRECONDITION_FAILED',
        ),
      ),
  },
  {
    id: 'S5',
    from: ['READY'],
    trigger: 'ACTIVATED',
    to: 'WAITING_APPROVAL',
    nodeTypes: ['approval'],
    guard: (f) =>
      all(
        need(
          f.activation === undefined ? undefined : f.activation === 'APPROVAL_OPEN',
          'PRECONDITION_FAILED',
        ),
      ),
  },
  {
    id: 'S6',
    from: ['READY', 'ASSIGNED'],
    trigger: 'START_STEP',
    to: 'IN_PROGRESS',
    nodeTypes: HUMAN_ASSIGNABLE,
    guard: (f) => all(actorAllowed(f), need(f.stepRevisionCurrent, 'CONFLICT_STALE_REVISION')),
  },
  {
    id: 'S7',
    from: ['ASSIGNED', 'IN_PROGRESS'],
    trigger: 'COMPLETE_STEP',
    to: 'COMPLETED',
    guard: (f) =>
      all(
        need(not(f.decisionBound), 'STEP_NOT_ACTIONABLE', RUNTIME_DETAIL_CODES.CONTROLLED_STEP),
        actorAllowed(f),
        need(f.stepRevisionCurrent, 'CONFLICT_STALE_REVISION'),
        f.decisionRevisionsCurrent === false ? { code: 'DECISION_SUPERSEDED' } : null,
        need(f.inputsValid, 'VALIDATION_FAILED'),
        need(not(f.holdsBlocking), 'HOLD_ACTIVE'),
        evidenceOk(f),
      ),
  },
  {
    id: 'S8',
    from: ['WAITING_APPROVAL'],
    trigger: 'APPROVAL_OUTCOME',
    to: 'COMPLETED',
    guard: (f) =>
      all(
        need(
          f.approvalOutcome === undefined
            ? undefined
            : APPROVAL_OUTCOMES.includes(f.approvalOutcome),
          'VALIDATION_FAILED',
        ),
        need(f.clearanceCurrent, 'DECISION_SUPERSEDED'),
      ),
  },
  {
    id: 'S9',
    from: ['READY'],
    trigger: 'INTENT_RECORDED',
    to: 'WAITING_EXTERNAL',
    nodeTypes: EXTERNAL_NODES,
    guard: () => PASS,
  },
  {
    id: 'S10',
    from: ['WAITING_EXTERNAL'],
    trigger: 'ACTION_SUCCEEDED',
    to: 'COMPLETED',
    guard: () => PASS,
  },
  {
    id: 'S11',
    from: ['WAITING_EXTERNAL'],
    trigger: 'ACTION_FAILED_PERMANENT',
    to: 'FAILED',
    guard: () => PASS,
  },
  {
    id: 'S12',
    from: ['WAITING_EXTERNAL'],
    trigger: 'ACTION_RETRYABLE',
    to: 'WAITING_EXTERNAL',
    guard: (f) => all(need(f.withinRetryBudget, 'PRECONDITION_FAILED')),
  },
  {
    id: 'S13',
    from: ACTIONABLE,
    trigger: 'SYSTEM_BLOCK',
    to: 'BLOCKED',
    guard: (f) =>
      all(
        need(
          f.blockReasonCount === undefined ? undefined : f.blockReasonCount > 0,
          'PRECONDITION_FAILED',
        ),
      ),
  },
  {
    id: 'S14',
    from: ['BLOCKED'],
    trigger: 'BLOCK_CLEARED',
    to: 'RESUME',
    guard: (f) =>
      all(
        need(
          f.resumeState === undefined
            ? undefined
            : f.resumeState !== null && ACTIONABLE.includes(f.resumeState),
          'PRECONDITION_FAILED',
        ),
        need(
          f.blockReasonCount === undefined ? undefined : f.blockReasonCount === 0,
          'PRECONDITION_FAILED',
        ),
      ),
  },
  {
    id: 'S15',
    from: NON_TERMINAL,
    trigger: 'ALL_OBLIGATIONS_WAIVED',
    to: 'WAIVED',
    guard: (f) => all(need(stepWaivable(f.linkedObligations), 'WAIVER_NOT_PERMITTED')),
  },
  { id: 'S16', from: NON_TERMINAL, trigger: 'CANCEL', to: 'CANCELLED', guard: () => PASS },
  {
    id: 'S17',
    from: ['READY'],
    trigger: 'AUTO_ADVANCE',
    to: 'COMPLETED',
    nodeTypes: SYSTEM_NODES,
    guard: (f) => all(need(f.systemGuardsPass, 'PRECONDITION_FAILED')),
  },
  {
    id: 'S18',
    from: ['READY'],
    trigger: 'VALIDATION_FALSE',
    to: 'FAILED',
    nodeTypes: ['validation'],
    guard: (f) => all(need(f.hasFailureEdge, 'PRECONDITION_FAILED')),
  },
  {
    id: 'S19',
    from: ['COMPLETED', 'FAILED'],
    trigger: 'REWORK',
    to: 'UNCHANGED',
    guard: () => PASS,
  },
];

export function isTerminalStepState(state: StepState): boolean {
  return (STEP_TERMINAL_STATES as readonly string[]).includes(state);
}

/**
 * `WAIVED` only when every obligation the step exists to satisfy is `WAIVED` and waivable
 * (S10-DR-013). A step with no linked obligation is never waived. `undefined` when unknown.
 */
export function stepWaivable(linked: StepGuardFacts['linkedObligations']): boolean | undefined {
  if (linked === undefined) return undefined;
  return linked.length > 0 && linked.every((o) => o.status === 'WAIVED' && o.waivable);
}

/**
 * Finds the transition for `trigger` from `from` (`null` for a step not yet created). Command
 * triggers first check the run: a paused run is `STEP_NOT_ACTIONABLE` (`EXECUTION_PAUSED`) and a
 * terminal run `EXECUTION_NOT_ACTIONABLE` (S10-DR-091, S10-DR-064).
 */
export function resolveStepTransition(
  from: StepState | null,
  trigger: StepTrigger,
  facts: StepGuardFacts,
): TransitionResolution<StepTransition, StepState | 'RESUME' | 'UNCHANGED'> {
  if (STEP_COMMAND_TRIGGERS.includes(trigger)) {
    if (facts.runState === undefined) {
      return { ok: false, code: 'INTERNAL_ERROR', detail: GUARD_FACT_MISSING };
    }
    if (isTerminalExecutionState(facts.runState))
      return { ok: false, code: 'EXECUTION_NOT_ACTIONABLE' };
    if (facts.runState === 'PAUSED') {
      return {
        ok: false,
        code: 'STEP_NOT_ACTIONABLE',
        detail: RUNTIME_DETAIL_CODES.EXECUTION_PAUSED,
      };
    }
  }
  const rows = STEP_TRANSITIONS.filter(
    (row) =>
      row.trigger === trigger &&
      (row.from === null ? from === null : from !== null && row.from.includes(from)),
  );
  if (rows.some((row) => row.nodeTypes !== undefined) && facts.nodeType === undefined) {
    return { ok: false, code: 'INTERNAL_ERROR', detail: GUARD_FACT_MISSING };
  }
  const candidates = rows.filter(
    (row) =>
      row.nodeTypes === undefined ||
      (facts.nodeType !== undefined && row.nodeTypes.includes(facts.nodeType)),
  );
  if (candidates.length === 0) return { ok: false, code: 'STEP_NOT_ACTIONABLE' };
  const failures: GuardFailure[] = [];
  for (const row of candidates) {
    const outcome = row.guard(facts);
    if (outcome.ok) return { ok: true, transition: row, to: row.to };
    failures.push(outcome);
  }
  const best = all(...failures);
  return best.ok ? { ok: false, code: 'INTERNAL_ERROR' } : best;
}
