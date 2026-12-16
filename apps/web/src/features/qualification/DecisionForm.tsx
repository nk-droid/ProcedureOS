import { useId, useState } from 'react';
import type { FormEvent } from 'react';
import { formatInstant } from '@procedureos/contracts';
import type {
  ExecutionView,
  QualificationDisposition,
  RecordQualificationDecisionResult,
} from '@procedureos/contracts';
import { ErrorState } from '@procedureos/ui-kit';
import { Msg, useT } from '../../app/i18n/Msg.js';
import { CommandFeedback } from '../../app/state/OutcomeUnknown.js';
import { useCommand } from '../../app/state/useCommand.js';
import { Field } from '../../app/ui/Field.js';

/*
 * The control owner's "record qualification decision" action (T17-028 thin, S13
 * `recordQualificationDecision`). The form sends what the user chose and the revisions they looked
 * at; whether the decision is allowed is the server's. An `OBLIGATION_UNSATISFIED` refusal names
 * the open obligations (field errors `obligations.<key>`) in a panel with the correlation ID: the
 * attempt is also in the audit trail (SEQ-07). The form keeps its input after every refusal.
 */

const DECIDABLE = ['QUALIFIED', 'QUALIFIED_WITH_RESTRICTIONS'] as const;
type Decidable = (typeof DECIDABLE)[number];

const isDecidable = (value: QualificationDisposition): value is Decidable =>
  (DECIDABLE as readonly string[]).includes(value);

export const MIN_RATIONALE_LENGTH = 10;

/** The keys of the obligations a refusal names, from its `obligations.<key>` field errors. */
export function missingObligations(
  fieldErrors: readonly { readonly path: string }[],
): readonly string[] {
  const keys = fieldErrors
    .filter((error) => error.path.startsWith('obligations.'))
    .map((error) => error.path.slice('obligations.'.length));
  return [...new Set(keys)];
}

export function DecisionForm({
  run,
  stepId,
  onRecorded,
}: {
  run: ExecutionView;
  stepId: ExecutionView['activeSteps'][number]['stepId'];
  onRecorded: (record: RecordQualificationDecisionResult) => void;
}): React.JSX.Element {
  const t = useT();
  const summaryId = useId();
  const permitted = (run.currentDecision?.permittedDispositions ?? []).filter(isDecidable);
  const options: readonly Decidable[] = permitted.length > 0 ? permitted : DECIDABLE;
  const [disposition, setDisposition] = useState<Decidable | undefined>(
    options.length === 1 ? options[0] : undefined,
  );
  const [validUntil, setValidUntil] = useState('');
  const [inspectionPlan, setInspectionPlan] = useState('');
  const [qualityOwner, setQualityOwner] = useState('');
  const [rationale, setRationale] = useState('');
  const decide = useCommand('recordQualificationDecision', {
    confirm: true,
    onSuccess: (ok) => {
      if (ok !== undefined) onRecorded(ok.result);
    },
  });
  const scopeVersionId = run.scope?.scopeVersionId;
  const incomplete =
    disposition === undefined ||
    scopeVersionId === undefined ||
    rationale.trim().length < MIN_RATIONALE_LENGTH;

  const onSubmit = (event: FormEvent<HTMLFormElement>): void => {
    event.preventDefault();
    if (incomplete || decide.submitting || decide.confirming) return;
    const inputs = {
      ...(qualityOwner.trim() === '' ? {} : { namedQualityOwnerAccountId: qualityOwner.trim() }),
      ...(inspectionPlan.trim() === ''
        ? {}
        : { receivingInspectionPlanRef: inspectionPlan.trim() }),
    };
    decide.submit({
      payload: {
        runId: run.runId,
        stepId,
        scopeVersionId,
        expectedDecisionRevision: run.revisions.decision,
        expectedObligationRevision: run.revisions.obligation,
        requestedDisposition: disposition,
        ...(validUntil === ''
          ? {}
          : { requestedValidUntil: formatInstant(new Date(`${validUntil}T23:59:59.000Z`)) }),
        ...(Object.keys(inputs).length === 0 ? {} : { restrictionInputs: inputs }),
        rationale,
      },
    });
  };

  const locked = decide.confirming || decide.submitting;
  const missing =
    decide.phase === 'REJECTED' && decide.error?.code === 'OBLIGATION_UNSATISFIED'
      ? missingObligations(decide.error.fieldErrors)
      : undefined;
  const reasons =
    decide.phase === 'REJECTED' && decide.error !== undefined && missing === undefined
      ? decide.error.fieldErrors
          .filter((error) => error.code.startsWith('CUSTOM:'))
          .map((error) => error.code.slice('CUSTOM:'.length))
      : [];

  return (
    <form
      className="pos-form"
      noValidate
      onSubmit={onSubmit}
      aria-label={t('pos.qualdecision.form')}
      data-testid="qualification-form"
    >
      <fieldset className="pos-field" disabled={locked}>
        <legend className="pos-field__label">
          <Msg id="pos.qualdecision.disposition" />
        </legend>
        {options.map((value) => (
          <label key={value} className="pos-radio">
            <input
              type="radio"
              name="disposition"
              value={value}
              checked={disposition === value}
              onChange={() => {
                setDisposition(value);
              }}
            />{' '}
            <Msg
              id={
                value === 'QUALIFIED'
                  ? 'pos.qualdecision.disposition.QUALIFIED'
                  : 'pos.qualdecision.disposition.QUALIFIED_WITH_RESTRICTIONS'
              }
            />
          </label>
        ))}
      </fieldset>
      <fieldset className="pos-form__group" disabled={locked}>
        <Field label="pos.qualdecision.validUntilInput" hint="pos.qualdecision.validUntilHint">
          {(ids) => (
            <input
              {...ids}
              className="pos-input"
              type="date"
              name="validUntil"
              value={validUntil}
              onChange={(event) => {
                setValidUntil(event.target.value);
              }}
            />
          )}
        </Field>
        <Field label="pos.qualdecision.inspectionPlan">
          {(ids) => (
            <input
              {...ids}
              className="pos-input"
              name="receivingInspectionPlanRef"
              value={inspectionPlan}
              onChange={(event) => {
                setInspectionPlan(event.target.value);
              }}
            />
          )}
        </Field>
        <Field label="pos.qualdecision.qualityOwner">
          {(ids) => (
            <input
              {...ids}
              className="pos-input"
              name="namedQualityOwnerAccountId"
              value={qualityOwner}
              onChange={(event) => {
                setQualityOwner(event.target.value);
              }}
            />
          )}
        </Field>
        <Field label="pos.qualdecision.rationale" hint="pos.qualdecision.rationaleHint">
          {(ids) => (
            <textarea
              {...ids}
              className="pos-input"
              name="rationale"
              rows={4}
              value={rationale}
              onChange={(event) => {
                setRationale(event.target.value);
              }}
            />
          )}
        </Field>
      </fieldset>
      {scopeVersionId === undefined ? (
        <p role="note" data-testid="qualification-no-scope">
          <Msg id="pos.qualdecision.noScope" />
        </p>
      ) : null}
      {missing === undefined ? (
        <CommandFeedback command={decide} headingLevel={5} />
      ) : (
        <div
          id={summaryId}
          data-testid="qualification-rejection"
          data-error-code="OBLIGATION_UNSATISFIED"
        >
          <ErrorState
            tone="warning"
            announce
            headingLevel={5}
            title={<Msg id="pos.qualdecision.rejected.title" />}
            message={<Msg id="pos.qualdecision.rejected.message" />}
            remediation={
              missing.length === 0 ? undefined : (
                <>
                  <p>
                    <Msg id="pos.qualdecision.rejected.missing" />
                  </p>
                  <ul className="pos-list" data-testid="missing-obligations">
                    {missing.map((key) => (
                      <li key={key} data-obligation={key}>
                        <code className="pos-code">{key}</code>
                      </li>
                    ))}
                  </ul>
                  <p>
                    <Msg id="pos.qualdecision.rejected.audit" />
                  </p>
                </>
              )
            }
            {...(decide.view?.correlationId === undefined
              ? {}
              : { correlationId: decide.view.correlationId })}
          />
        </div>
      )}
      {reasons.length === 0 ? null : (
        <ul className="pos-list" data-testid="qualification-reasons">
          {reasons.map((reason) => (
            <li key={reason}>
              <Msg id="pos.approvals.reason" /> <code className="pos-code">{reason}</code>
            </li>
          ))}
        </ul>
      )}
      {decide.confirming && disposition !== undefined ? (
        <div
          role="group"
          aria-label={t('pos.qualdecision.confirm.label')}
          data-testid="qualification-confirm"
        >
          <p>
            <Msg
              id={
                disposition === 'QUALIFIED'
                  ? 'pos.qualdecision.confirm.qualified'
                  : 'pos.qualdecision.confirm.restricted'
              }
            />
          </p>
          <button
            type="button"
            className="pos-button pos-button--primary"
            onClick={() => {
              decide.confirm();
            }}
          >
            <Msg id="pos.qualdecision.confirm.action" />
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
              id={decide.submitting ? 'pos.approvals.dialog.submitting' : 'pos.qualdecision.record'}
            />
          </button>
        </div>
      )}
    </form>
  );
}
