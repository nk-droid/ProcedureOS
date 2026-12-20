import type { ExecutionView, RequiredEvidenceItem } from '@procedureos/contracts';
import type { TaskDetailView } from '../../app/bridge/proposedQueries.js';
import { PARTICIPANT_STEP_TYPES, evidenceOf, isViewersTurn, stepTurn } from './checklist.js';
import type { ActiveStep } from './checklist.js';
import { TERMINAL_STATES } from './labels.js';

/*
 * The open work of one run, from the server's answers: what each active step needs, and whether
 * the viewer may do it. Nothing here decides authorization; a step the server gives no clear
 * answer for is left out rather than guessed at.
 */

export type OpenWorkKind =
  | 'submit'
  /** The last evidence was not accepted, so new evidence is needed. */
  | 'resubmit'
  | 'check'
  | 'complete'
  | 'task'
  | 'approve'
  | 'decide';

export type OpenWork = {
  readonly stepId: ActiveStep['stepId'];
  /** The graph node the step's title is written from. */
  readonly nodeId: string;
  readonly kind: OpenWorkKind;
  readonly mine: boolean;
  /** Who the step waits for, when the server names a role. */
  readonly roleKey?: string;
  readonly dueAt?: ActiveStep['dueAt'];
};

/** The server's answers about one run's active steps; a step without an answer is absent. */
export type RunAnswers = {
  readonly tasks: ReadonlyMap<string, Pick<TaskDetailView, 'actions' | 'approval'>>;
  readonly evidence: readonly RequiredEvidenceItem[] | undefined;
};

/** The run page tab on which the work is done. */
export const WORK_TABS: Readonly<Record<OpenWorkKind, 'steps' | 'evidence' | 'approvals'>> = {
  submit: 'evidence',
  resubmit: 'evidence',
  check: 'evidence',
  complete: 'steps',
  task: 'steps',
  approve: 'approvals',
  decide: 'approvals',
};

/** The active steps the task view answers for: participant steps and approvals. */
export const askable = (run: ExecutionView): readonly ActiveStep[] =>
  run.activeSteps.filter(
    (step) =>
      step.state !== 'LOCKED' &&
      (step.nodeType === 'approval' || PARTICIPANT_STEP_TYPES.has(step.nodeType)),
  );

type Found = Pick<OpenWork, 'kind' | 'mine' | 'roleKey'>;

function approvalWork(task: Pick<TaskDetailView, 'actions' | 'approval'>): Found | undefined {
  if (task.approval?.resolved === true) return undefined;
  return {
    kind: 'approve',
    mine: task.actions.decide.allowed,
    ...(task.approval === undefined ? {} : { roleKey: task.approval.roleKey }),
  };
}

function participantWork(
  run: ExecutionView,
  step: ActiveStep,
  task: Pick<TaskDetailView, 'actions'>,
  item: RequiredEvidenceItem | undefined,
): Found {
  const turn = stepTurn(task, item);
  const role = turn?.roleKey === undefined ? {} : { roleKey: turn.roleKey };
  if (turn?.kind === 'check') return { kind: 'check', mine: true, ...role };
  if (turn?.kind === 'review') return { kind: 'check', mine: false, ...role };
  const mine = task.actions.complete.allowed && isViewersTurn(run, step);
  if (step.nodeType !== 'evidence_collection') return { kind: 'task', mine };
  const next = item?.nextAction.kind;
  return {
    kind: next === 'SUBMIT' ? 'submit' : next === 'REPLACE' ? 'resubmit' : 'complete',
    mine,
  };
}

function workOf(
  run: ExecutionView,
  step: ActiveStep,
  { tasks, evidence }: RunAnswers,
): Found | undefined {
  if (step.state === 'LOCKED') return undefined;
  if (step.nodeType === 'service_action') {
    const action = run.nextActions.find((candidate) => candidate.stepId === step.stepId);
    return action === undefined ? undefined : { kind: 'decide', mine: action.allowed };
  }
  const task = tasks.get(step.stepId);
  if (task === undefined) return undefined;
  if (step.nodeType === 'approval') return approvalWork(task);
  if (!PARTICIPANT_STEP_TYPES.has(step.nodeType)) return undefined;
  return participantWork(run, step, task, evidenceOf(evidence, step.stepId));
}

/** What the run waits for now, in the server's step order; nothing once it has ended. */
export function openWork(run: ExecutionView, answers: RunAnswers): readonly OpenWork[] {
  if (run.terminal !== undefined || TERMINAL_STATES.includes(run.state)) return [];
  return run.activeSteps.flatMap((step) => {
    const found = workOf(run, step, answers);
    return found === undefined
      ? []
      : [
          {
            stepId: step.stepId,
            nodeId: step.nodeId,
            ...found,
            ...(step.dueAt === undefined ? {} : { dueAt: step.dueAt }),
          },
        ];
  });
}
