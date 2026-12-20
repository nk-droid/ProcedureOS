import type { ReactNode } from 'react';
import type { PrefixedId } from '@procedureos/contracts';

/**
 * Slots other screens fill in the execution workspace. The participant task, approvals and
 * evidence-submission views (T17-022/024, T12-032) register here when they land, so the workspace
 * has one place to mount them and no dependency on their code. An empty slot renders the
 * workspace's neutral empty state.
 */
export type ExecutionSlotProps = {
  readonly runId: PrefixedId<'run'>;
  /** Limits a step-level slot (the participant task) to one step, for the checklist row. */
  readonly stepId?: PrefixedId<'stp'>;
  /** The step's evidence was accepted: completing the step is what is left to do. */
  readonly evidenceAccepted?: boolean;
};
export type ExecutionSlot = (props: ExecutionSlotProps) => ReactNode;

export const EXECUTION_SLOTS: {
  /** Approvals tab: approval requests of the run and the decision form. */
  approvals?: ExecutionSlot;
  /** Evidence tab, below the required-evidence summary: the submission form. */
  evidenceSubmission?: ExecutionSlot;
  /** Approvals tab, below the approvals: the qualification decision and record (T17-028). */
  qualification?: ExecutionSlot;
  /** Steps tab: the participant task view, inside the checklist row of the viewer's step. */
  participantTask?: ExecutionSlot;
} = {};
