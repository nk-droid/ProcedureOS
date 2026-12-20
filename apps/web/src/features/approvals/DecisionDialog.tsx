import { useEffect, useId, useRef, useState } from 'react';
import type { FormEvent } from 'react';
import type { ApprovalOutcome, ExecutionRevisions } from '@procedureos/contracts';
import type { DecideApprovalResult } from '@procedureos/contracts/work';
import type { TaskDetailView } from '../../app/bridge/proposedQueries.js';
import { Msg, useT } from '../../app/i18n/Msg.js';
import type { MessageId } from '../../app/i18n/messages.js';
import { CommandFeedback } from '../../app/state/OutcomeUnknown.js';
import { useCommand } from '../../app/state/useCommand.js';
import { Field } from '../../app/ui/Field.js';
import '../evidence/choice.css';
import { reasonMessageId, refusalOf } from './reasons.js';

/*
 * The decision dialog (T17-024 thin, SINGLE approvals): outcome, comment where the policy requires
 * one, a confirm step, then `decideApproval` with the revisions the user looked at (S17-DR-005).
 * The policy's outcomes and comment rules come from the task detail; the server enforces them
 * again and its refusal (separation of duties, permission, already decided, superseded) is shown
 * with its reason. The comment stays in the form after every refusal. A procedure has no way back
 * to an earlier step in this release, so anything but an approval says what it does to the run.
 */

export const OUTCOME_LABELS: Readonly<Record<ApprovalOutcome, MessageId>> = {
  APPROVE: 'pos.approvals.outcome.approve',
  REJECT: 'pos.approvals.outcome.reject',
  REQUEST_CHANGES: 'pos.approvals.outcome.requestChanges',
};

export function DecisionDialog({
  task,
  revisions,
  onClose,
  onDecided,
  onRefresh,
  refreshing,
}: {
  task: TaskDetailView;
  revisions: ExecutionRevisions;
  onClose: () => void;
  onDecided: (result: DecideApprovalResult, outcome: ApprovalOutcome) => void;
  onRefresh: () => void;
  refreshing: boolean;
}): React.JSX.Element | null {
  const t = useT();
  const titleId = useId();
  const headingRef = useRef<HTMLHeadingElement>(null);
  const approval = task.approval;
  const [outcome, setOutcome] = useState<ApprovalOutcome | undefined>(undefined);
  const [comment, setComment] = useState('');
  const decide = useCommand('decideApproval', {
    confirm: true,
    onSuccess: (ok) => {
      if (ok !== undefined && outcome !== undefined) onDecided(ok.result, outcome);
    },
  });
  const submitting = decide.submitting;
  useEffect(() => {
    headingRef.current?.focus();
  }, []);
  // Escape closes the dialog unless a decision is being sent.
  useEffect(() => {
    const onKey = (event: KeyboardEvent): void => {
      if (event.key === 'Escape' && !submitting) onClose();
    };
    document.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('keydown', onKey);
    };
  }, [onClose, submitting]);
  if (approval === undefined) return null;

  const commentNeeded = outcome !== undefined && approval.commentRequiredFor.includes(outcome);
  const incomplete = outcome === undefined || (commentNeeded && comment.trim() === '');

  const onSubmit = (event: FormEvent<HTMLFormElement>): void => {
    event.preventDefault();
    if (incomplete || decide.submitting || decide.confirming) return;
    decide.submit({
      payload: {
        stepId: task.stepId,
        outcome,
        ...(comment.trim() === '' ? {} : { comment }),
        expected: {
          stepRevision: task.stepRevision,
          decisionRevision: revisions.decision,
          obligationRevision: revisions.obligation,
        },
      },
    });
  };
  const refusal =
    decide.phase === 'REJECTED' && decide.error !== undefined ? refusalOf(decide.error) : undefined;

  return (
    <section
      role="dialog"
      aria-modal="true"
      aria-labelledby={titleId}
      className="pos-dialog"
      data-testid="decision-dialog"
    >
      {/* The card already shows the task title; the heading stays for focus and screen readers. */}
      <h5 id={titleId} ref={headingRef} tabIndex={-1} className="pos-visually-hidden">
        <Msg id="pos.approvals.dialog.title" values={{ title: task.title }} />
      </h5>
      <form
        className="pos-form pos-wideform"
        noValidate
        onSubmit={onSubmit}
        aria-label={t('pos.approvals.dialog.form')}
      >
        <fieldset className="pos-field" disabled={decide.confirming || decide.submitting}>
          <legend className="pos-field__label">
            <Msg id="pos.approvals.dialog.outcome" />
          </legend>
          <div className="pos-choice-group">
            {approval.outcomes.map((value) => (
              <label key={value} className="pos-choice">
                <input
                  type="radio"
                  name="outcome"
                  value={value}
                  checked={outcome === value}
                  onChange={() => {
                    setOutcome(value);
                  }}
                />
                <Msg id={OUTCOME_LABELS[value]} />
              </label>
            ))}
          </div>
          {outcome === undefined || outcome === 'APPROVE' ? null : (
            <p className="pos-approval-warning" role="status" data-testid="outcome-ends-run">
              <Msg
                id={
                  outcome === 'REQUEST_CHANGES'
                    ? 'pos.approvals.dialog.endsRun.requestChanges'
                    : 'pos.approvals.dialog.endsRun.reject'
                }
              />
            </p>
          )}
        </fieldset>
        <Field
          label={
            commentNeeded ? 'pos.approvals.dialog.commentRequired' : 'pos.approvals.dialog.comment'
          }
          hint="pos.approvals.dialog.commentHint"
        >
          {(ids) => (
            <textarea
              {...ids}
              className="pos-input"
              name="comment"
              rows={3}
              disabled={decide.confirming || decide.submitting}
              aria-required={commentNeeded || undefined}
              value={comment}
              onChange={(event) => {
                setComment(event.target.value);
              }}
            />
          )}
        </Field>
        {refusal === undefined ? null : (
          <div data-testid="approval-refusal" data-error-code={refusal.code}>
            <CommandFeedback
              command={decide}
              headingLevel={6}
              onRefresh={onRefresh}
              refreshing={refreshing}
              reasonText={reasonMessageId}
            />
          </div>
        )}
        {decide.phase === 'OUTCOME_UNKNOWN' || decide.phase === 'ACCEPTED_PENDING' ? (
          <CommandFeedback command={decide} headingLevel={6} />
        ) : null}
        {decide.confirming && outcome !== undefined ? (
          <div
            role="group"
            aria-label={t('pos.approvals.confirm.label')}
            data-testid="decision-confirm"
          >
            <p>
              <Msg
                id="pos.approvals.confirm.text"
                values={{ outcome: t(OUTCOME_LABELS[outcome]) }}
              />
            </p>
            <button
              type="button"
              className="pos-button pos-button--primary"
              onClick={() => {
                decide.confirm();
              }}
            >
              <Msg id="pos.approvals.confirm.action" />
            </button>{' '}
            <button
              type="button"
              className="pos-button"
              onClick={() => {
                decide.cancel();
              }}
            >
              <Msg id="pos.approvals.confirm.back" />
            </button>
          </div>
        ) : (
          <div className="pos-form__actions">
            <button
              type="submit"
              className="pos-button pos-button--primary"
              aria-disabled={incomplete || decide.submitting || undefined}
            >
              <Msg
                id={
                  decide.submitting
                    ? 'pos.approvals.dialog.submitting'
                    : 'pos.approvals.dialog.review'
                }
              />
            </button>{' '}
            <button type="button" className="pos-button" onClick={onClose}>
              <Msg id="pos.approvals.dialog.cancel" />
            </button>
          </div>
        )}
      </form>
    </section>
  );
}
