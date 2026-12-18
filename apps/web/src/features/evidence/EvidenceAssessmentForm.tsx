import { useState } from 'react';
import type { FormEvent } from 'react';
import type { EvidenceCurrentItem, ExecutionView, PrefixedId } from '@procedureos/contracts';
import { Msg, useT } from '../../app/i18n/Msg.js';
import { CommandFeedback } from '../../app/state/OutcomeUnknown.js';
import { useCommand } from '../../app/state/useCommand.js';
import './choice.css';
import { Field } from '../../app/ui/Field.js';

/*
 * The reviewer's assessment (T12-033 thin): accept or reject one evidence version with a statement,
 * and a reason when rejecting. Who may assess, and the separation of duties (the submitter cannot
 * accept their own evidence), are the server's; its refusal is shown as it came (S12-DR-037).
 */

type Choice = 'ACCEPTED' | 'REJECTED';

export function EvidenceAssessmentForm({
  evidence,
  obligationId,
  run,
  obligationRevision,
  onRefresh,
  refreshing,
}: {
  evidence: EvidenceCurrentItem;
  obligationId: PrefixedId<'obl'>;
  run: ExecutionView;
  obligationRevision: number;
  onRefresh: () => void;
  refreshing: boolean;
}): React.JSX.Element {
  const t = useT();
  const [choice, setChoice] = useState<Choice>('ACCEPTED');
  const [statement, setStatement] = useState('');
  const [reason, setReason] = useState('');
  const [done, setDone] = useState<Choice | null>(null);
  const assess = useCommand('recordEvidenceAssessment', {
    onSuccess: () => {
      setDone(choice);
    },
  });
  const reasonMissing = choice === 'REJECTED' && reason.trim() === '';
  const incomplete = statement.trim() === '' || reasonMissing;

  const onSubmit = (event: FormEvent<HTMLFormElement>): void => {
    event.preventDefault();
    if (incomplete || assess.submitting) return;
    setDone(null);
    assess.submit({
      payload: {
        evidenceId: evidence.evidenceId,
        obligationId,
        expectedRevisions: {
          decisionRevision: run.revisions.decision,
          obligationRevision,
        },
        method: 'HUMAN_ATTESTED',
        acceptance: choice,
        statement,
        ...(reason.trim() === '' ? {} : { reason }),
      },
    });
  };

  return (
    <form
      className="pos-form pos-wideform"
      noValidate
      onSubmit={onSubmit}
      aria-label={t('pos.evidence.assess.form', { version: evidence.versionNo })}
      data-testid="evidence-assess-form"
    >
      <h5 className="pos-section__title">
        <Msg id="pos.evidence.assess.title" values={{ version: evidence.versionNo }} />
      </h5>
      <fieldset className="pos-field">
        <legend className="pos-field__label">
          <Msg id="pos.evidence.assess.decision" />
        </legend>
        <div className="pos-choice-group">
          {(['ACCEPTED', 'REJECTED'] as const).map((value) => (
            <label key={value} className="pos-choice">
              <input
                type="radio"
                name={`assessment-${evidence.evidenceId}`}
                value={value}
                checked={choice === value}
                onChange={() => {
                  setChoice(value);
                }}
              />
              <Msg
                id={
                  value === 'ACCEPTED' ? 'pos.evidence.assess.accept' : 'pos.evidence.assess.reject'
                }
              />
            </label>
          ))}
        </div>
      </fieldset>
      <Field label="pos.evidence.assess.statement" hint="pos.evidence.assess.statementHint">
        {(ids) => (
          <textarea
            {...ids}
            className="pos-input"
            name="statement"
            rows={3}
            value={statement}
            onChange={(event) => {
              setStatement(event.target.value);
            }}
          />
        )}
      </Field>
      <Field
        label={
          choice === 'REJECTED'
            ? 'pos.evidence.assess.reasonRequired'
            : 'pos.evidence.assess.reason'
        }
      >
        {(ids) => (
          <textarea
            {...ids}
            className="pos-input"
            name="reason"
            rows={2}
            value={reason}
            onChange={(event) => {
              setReason(event.target.value);
            }}
          />
        )}
      </Field>
      <CommandFeedback
        command={assess}
        headingLevel={6}
        onRefresh={onRefresh}
        refreshing={refreshing}
      />
      <div className="pos-form__actions">
        <button
          type="submit"
          className="pos-button pos-button--primary"
          aria-disabled={incomplete || assess.submitting || undefined}
        >
          <Msg id="pos.evidence.assess.action" />
        </button>
        <p role="status" className="pos-form__status" data-testid="assess-status">
          {done === null ? null : (
            <Msg
              id={
                done === 'ACCEPTED'
                  ? 'pos.evidence.assess.doneAccepted'
                  : 'pos.evidence.assess.doneRejected'
              }
            />
          )}
        </p>
      </div>
    </form>
  );
}
