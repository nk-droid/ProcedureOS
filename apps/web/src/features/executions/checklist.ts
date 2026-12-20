import type { ExecutionView, ObligationView, RequiredEvidenceItem } from '@procedureos/contracts';
import type { TaskDetailView } from '../../app/bridge/proposedQueries.js';
import type { MessageId } from '../../app/i18n/messages.js';
import type { StateTone } from '../../app/ui/Lozenge.js';
import { TERMINAL_STATES } from './labels.js';

/*
 * The run's checklist ("What this needs"): one row per obligation the current decision applies,
 * in the server's order, joined to its active step by node; active steps without an obligation
 * (a scope review, the qualification decision) are rows too. Rows are grouped into the stages
 * before the decision (execution gates), the decision (the controlled decision step) and after it
 * (qualification conditions). Without the obligations (not served, or still loading) the active
 * steps are the list and the progress comes from the run's obligation counts.
 *
 * Nothing here decides authorization: a row is the viewer's turn only when its step is a human or
 * evidence step the server still accepts a command for and says is theirs, evidence it says they
 * may check or an approval it says they may decide (`StepTurns`), or the decision it offers them.
 */

/**
 * What an open step needs when it is not simply the viewer's to do on its task card:
 * - `checking`: the server is still being asked;
 * - `other`: it is assigned to someone else;
 * - `review`: evidence was submitted and waits for a reviewer, who is not the viewer;
 * - `check`: evidence was submitted and the viewer may check it;
 * - `complete`: the evidence was accepted and the viewer marks their step complete;
 * - `approve`: an approval that waits for the viewer.
 */
export type StepTurn = {
  readonly kind: 'checking' | 'other' | 'review' | 'check' | 'complete' | 'approve';
  /** The role that checks the evidence, when the server names it. */
  readonly roleKey?: string;
};
export type StepTurns = ReadonlyMap<string, StepTurn>;
const NO_TURNS: StepTurns = new Map();

/** The evidence an active step collects: the open requirement the server ties to the step. */
export function evidenceOf(
  required: readonly RequiredEvidenceItem[] | undefined,
  stepId: string,
): RequiredEvidenceItem | undefined {
  return required?.find((item) => item.stepIds?.some((id) => id === stepId) === true);
}

/** Evidence an approval writes itself when it is decided; nobody submits it. */
export const recordedByApproval = (item: RequiredEvidenceItem): boolean =>
  item.contract.acceptedTypes.includes('APPROVAL_RECORD');

/** `StepTurn` from the server's answers; `undefined` when the step is the viewer's to do. */
export function stepTurn(
  task: Pick<TaskDetailView, 'actions'> | undefined,
  item: RequiredEvidenceItem | undefined,
): StepTurn | undefined {
  const role = item?.nextAction.roleKey ?? item?.contract.reviewerRole?.roleKey;
  const named = role === undefined ? {} : { roleKey: role };
  if (item?.nextAction.kind === 'ASSESS')
    return { kind: item.nextAction.permitted ? 'check' : 'review', ...named };
  if (item?.nextAction.kind === 'WAIT_FOR_REVIEW') return { kind: 'review', ...named };
  if (task?.actions.complete.reasonCode === 'NOT_ASSIGNEE') return { kind: 'other' };
  return item?.nextAction.kind === 'NONE' ? { kind: 'complete' } : undefined;
}

/** An approval still open for a decision; `getTaskDetail` says whether it is the viewer's. */
export const isOpenApproval = (step: ActiveStep): boolean =>
  step.nodeType === 'approval' && step.state !== 'LOCKED' && step.state !== 'BLOCKED';

/** `StepTurn` of an approval; `undefined` when it waits for someone else. */
export const approvalTurn = (
  task: Pick<TaskDetailView, 'actions' | 'approval'> | undefined,
): StepTurn | undefined =>
  task?.actions.decide.allowed === true && task.approval?.resolved !== true
    ? { kind: 'approve' }
    : undefined;

export type ChecklistStage = 'before' | 'decision' | 'after';

export type RowStatus =
  'done' | 'waived' | 'breached' | 'review' | 'turn' | 'waiting' | 'blocked' | 'later';

export type ActiveStep = ExecutionView['activeSteps'][number];

export type ChecklistRow = {
  /** The obligation id, or the step id for a row without an obligation. */
  readonly id: string;
  /** The obligation key or node id the title is written from. */
  readonly key: string;
  readonly status: RowStatus;
  readonly stage: ChecklistStage;
  /** Counts toward "N of M done" (obligations only). */
  readonly counts: boolean;
  readonly step?: ActiveStep;
  readonly obligation?: ObligationView;
  /** What an open participant step needs, when it is not simply the viewer's to do. */
  readonly turn?: StepTurn;
};

export type Checklist = {
  readonly rows: readonly ChecklistRow[];
  /** Rows come from the obligations and carry stages. */
  readonly grouped: boolean;
  readonly done: number;
  readonly total: number;
  /** The first row that needs the viewer, else the first row waiting on someone. */
  readonly next?: ChecklistRow;
  /** The open row after `next`. */
  readonly then?: ChecklistRow;
};

export const ROW_TONES: Readonly<Record<RowStatus, StateTone>> = {
  done: 'done',
  waived: 'done',
  breached: 'refused',
  review: 'turn',
  turn: 'turn',
  waiting: 'waiting',
  blocked: 'refused',
  later: 'neutral',
};

export const ROW_LABELS: Readonly<Record<RowStatus, MessageId>> = {
  done: 'pos.ui.state.done',
  waived: 'pos.execution.row.waived',
  breached: 'pos.execution.row.breached',
  review: 'pos.execution.row.review',
  turn: 'pos.ui.state.turn',
  waiting: 'pos.ui.state.waiting',
  blocked: 'pos.execution.row.blocked',
  later: 'pos.ui.state.neutral',
};

const isDecisionStep = (step: ActiveStep): boolean => step.nodeType === 'service_action';

/** Steps a participant completes on the task card (the participant slot). */
export const PARTICIPANT_STEP_TYPES: ReadonlySet<string> = new Set([
  'human_task',
  'evidence_collection',
]);
const ACTIONABLE_STATES: ReadonlySet<string> = new Set(['READY', 'ASSIGNED', 'IN_PROGRESS']);

/**
 * A participant step the run still accepts a command for, unless the server said this viewer may
 * not (a `nextActions` entry with `allowed: false`).
 */
export function isViewersTurn(run: Pick<ExecutionView, 'nextActions'>, step: ActiveStep): boolean {
  return (
    PARTICIPANT_STEP_TYPES.has(step.nodeType) &&
    ACTIONABLE_STATES.has(step.state) &&
    !run.nextActions.some((action) => action.stepId === step.stepId && !action.allowed)
  );
}

function stepStatus(
  run: Pick<ExecutionView, 'nextActions'>,
  step: ActiveStep,
  turns: StepTurns,
): RowStatus {
  if (step.state === 'BLOCKED') return 'blocked';
  if (step.state === 'LOCKED') return 'later';
  const kind = turns.get(step.stepId)?.kind;
  if (kind === 'approve') return 'turn';
  if (isDecisionStep(step)) {
    return run.nextActions.some((a) => a.stepId === step.stepId && a.allowed) ? 'turn' : 'waiting';
  }
  if (!isViewersTurn(run, step)) return 'waiting';
  return kind === undefined || kind === 'check' || kind === 'complete' ? 'turn' : 'waiting';
}

function obligationStatus(
  run: Pick<ExecutionView, 'nextActions'>,
  obligation: ObligationView,
  step: ActiveStep | undefined,
  turns: StepTurns,
): RowStatus {
  switch (obligation.status) {
    case 'SATISFIED':
      return 'done';
    case 'WAIVED':
      return 'waived';
    case 'BREACHED':
      return 'breached';
    case 'REQUIRES_REVIEW':
      return 'review';
    case 'ACTIVE':
    case 'RETIRED':
    case 'TRANSFERRED':
      return step === undefined ? 'later' : stepStatus(run, step, turns);
  }
}

/** Obligations that apply now: activated by the current decision, not retired or moved. */
function applicable(obligations: readonly ObligationView[]): ObligationView[] {
  return obligations.filter(
    (obligation) =>
      obligation.activationState === 'ACTIVATED_BY_CURRENT_DECISION' &&
      obligation.status !== 'RETIRED' &&
      obligation.status !== 'TRANSFERRED',
  );
}

const OPEN: ReadonlySet<RowStatus> = new Set(['turn', 'review', 'waiting', 'blocked', 'later']);
const STAGE_ORDER: readonly ChecklistStage[] = ['before', 'decision', 'after'];

/** When a row's step was completed, from its obligation; the contracts carry no graph order. */
function completedAt(row: ChecklistRow): number | undefined {
  const { obligation } = row;
  if (obligation === undefined) return undefined;
  const at =
    obligation.satisfiedAt ??
    (row.status === 'done' || row.status === 'waived' ? obligation.statusChangedAt : undefined);
  return at === undefined ? undefined : Date.parse(at);
}

/**
 * The rows of one stage in the order the work went: completed rows by when they were completed,
 * then the rest (in progress, waiting, not started) in the server's order.
 */
export function inWorkOrder(rows: readonly ChecklistRow[]): ChecklistRow[] {
  const finished = rows
    .map((row) => ({ row, at: completedAt(row) }))
    .filter((entry): entry is { row: ChecklistRow; at: number } => entry.at !== undefined);
  const rest = rows.filter((row) => completedAt(row) === undefined);
  return [...finished.toSorted((a, b) => a.at - b.at).map((entry) => entry.row), ...rest];
}

/** The run has passed its decision: it ended, or the final decision was recorded. */
export function isPastDecision(
  run: Pick<ExecutionView, 'state' | 'terminal' | 'finalDecisionAck'>,
): boolean {
  return (
    run.terminal !== undefined ||
    run.finalDecisionAck !== undefined ||
    TERMINAL_STATES.includes(run.state)
  );
}

/**
 * What the progress block says. A run past its decision whose only open steps come after it is
 * "decision recorded" with the follow-ups still to come, never "unfinished".
 */
export function progressNote(
  run: Pick<ExecutionView, 'state' | 'terminal' | 'finalDecisionAck'>,
  checklist: Checklist,
): { readonly kind: 'steps' } | { readonly kind: 'followUps'; readonly count: number } {
  if (!isPastDecision(run)) return { kind: 'steps' };
  const open = checklist.rows.filter(
    (row) => row.counts && row.status !== 'done' && row.status !== 'waived',
  );
  return open.length > 0 && open.every((row) => row.stage === 'after')
    ? { kind: 'followUps', count: open.length }
    : { kind: 'steps' };
}

function withNext(rows: ChecklistRow[], grouped: boolean, done: number, total: number): Checklist {
  const ordered = STAGE_ORDER.flatMap((stage) =>
    inWorkOrder(rows.filter((row) => row.stage === stage)),
  );
  const open = ordered.filter((row) => OPEN.has(row.status) && row.status !== 'later');
  const next =
    open.find((row) => row.status === 'turn' || row.status === 'review') ??
    open.find((row) => row.status === 'waiting' || row.status === 'blocked');
  const then =
    next === undefined
      ? undefined
      : ordered.find((row) => row !== next && OPEN.has(row.status) && row.status !== 'blocked');
  return {
    rows: ordered,
    grouped,
    done,
    total,
    ...(next === undefined ? {} : { next }),
    ...(then === undefined ? {} : { then }),
  };
}

export function buildChecklist(
  run: Pick<ExecutionView, 'activeSteps' | 'nextActions' | 'obligations'>,
  obligations: readonly ObligationView[] | undefined,
  turns: StepTurns = NO_TURNS,
): Checklist {
  const turnOf = (step: ActiveStep | undefined): Pick<ChecklistRow, 'turn'> => {
    const turn = step === undefined ? undefined : turns.get(step.stepId);
    return turn === undefined ? {} : { turn };
  };
  const steps = run.activeSteps;
  const current = obligations === undefined ? [] : applicable(obligations);
  if (current.length === 0) {
    const counts = run.obligations;
    const done = counts.satisfied + counts.waived;
    const rows = steps.map((step): ChecklistRow => ({
      id: step.stepId,
      key: step.nodeId,
      status: stepStatus(run, step, turns),
      stage: isDecisionStep(step) ? 'decision' : 'before',
      counts: false,
      step,
      ...turnOf(step),
    }));
    return withNext(
      rows,
      false,
      done,
      done + counts.active + counts.requiresReview + counts.breached,
    );
  }
  const covered = new Set<string>();
  const rows: ChecklistRow[] = current.map((obligation) => {
    // A qualification condition names the decision step that attaches it, not a step of its own.
    const step =
      obligation.lifecycle === 'QUALIFICATION_CONDITION'
        ? undefined
        : steps.find((candidate) => candidate.nodeId === obligation.nodeId);
    if (step !== undefined) covered.add(step.stepId);
    return {
      id: obligation.obligationId,
      key: obligation.key,
      status: obligationStatus(run, obligation, step, turns),
      stage: obligation.lifecycle === 'QUALIFICATION_CONDITION' ? 'after' : 'before',
      counts: true,
      ...(step === undefined ? {} : { step }),
      ...turnOf(step),
      obligation,
    };
  });
  for (const step of steps) {
    if (covered.has(step.stepId)) continue;
    rows.push({
      id: step.stepId,
      key: step.nodeId,
      status: stepStatus(run, step, turns),
      stage: isDecisionStep(step) ? 'decision' : 'before',
      counts: false,
      step,
      ...turnOf(step),
    });
  }
  const counted = rows.filter((row) => row.counts);
  const done = counted.filter((row) => row.status === 'done' || row.status === 'waived').length;
  return withNext(rows, true, done, counted.length);
}
