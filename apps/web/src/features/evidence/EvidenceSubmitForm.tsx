import { useId, useState } from 'react';
import type { FormEvent } from 'react';
import type {
  EvidenceSubmissionResult,
  ExecutionView,
  RequiredEvidenceItem,
} from '@procedureos/contracts';
import { Msg, useT } from '../../app/i18n/Msg.js';
import { fieldErrorMessageId } from '../../app/state/fieldErrors.js';
import { CommandFeedback } from '../../app/state/OutcomeUnknown.js';
import { useCommand } from '../../app/state/useCommand.js';
import { Field } from '../../app/ui/Field.js';
import { CheckResults } from './CheckResults.js';
import { stepsFor, structuredFields, submittableTypes } from './evidenceModel.js';
import type { FieldRow, SubmittableType } from './evidenceModel.js';

/*
 * Submits structured or attestation evidence for one obligation (T12-032 thin, S12 `submitEvidence`).
 * The server judges the evidence: the form shows its answer (checks, method, acceptance, gate
 * reasons) and never computes acceptance. Input stays after any rejection.
 */

const emptyRow = (id: number): FieldRow => ({ id, key: '', value: '' });

export function EvidenceSubmitForm({
  item,
  run,
  obligationRevision,
  onRefresh,
  refreshing,
}: {
  item: RequiredEvidenceItem;
  run: ExecutionView;
  obligationRevision: number;
  onRefresh: () => void;
  refreshing: boolean;
}): React.JSX.Element | null {
  const t = useT();
  const types = submittableTypes(item);
  const steps = stepsFor(item, run);
  const [type, setType] = useState<SubmittableType>(types[0] ?? 'STRUCTURED_VALUE');
  const [stepId, setStepId] = useState(steps[0]?.stepId ?? '');
  const [rows, setRows] = useState<readonly FieldRow[]>([emptyRow(0)]);
  const [nextId, setNextId] = useState(1);
  const [statement, setStatement] = useState('');
  const [result, setResult] = useState<EvidenceSubmissionResult | undefined>(undefined);
  const submit = useCommand('submitEvidence', {
    onSuccess: (ok) => {
      if (ok === undefined) return;
      setResult(ok.result);
      setRows([emptyRow(nextId)]);
      setNextId(nextId + 1);
      setStatement('');
    },
  });
  const errorsId = useId();
  if (types.length === 0) {
    return (
      <p className="pos-field__hint" data-testid="evidence-no-form">
        <Msg id="pos.evidence.submit.noSupportedType" />
      </p>
    );
  }
  const step = steps.find((candidate) => candidate.stepId === stepId) ?? steps[0];
  const fields = structuredFields(rows);
  const incomplete =
    step === undefined ||
    (type === 'STRUCTURED_VALUE' ? Object.keys(fields).length === 0 : statement.trim() === '');
  const validation = submit.phase === 'REJECTED' && submit.error?.code === 'VALIDATION_FAILED';

  const onSubmit = (event: FormEvent<HTMLFormElement>): void => {
    event.preventDefault();
    if (incomplete || submit.submitting) return;
    setResult(undefined);
    submit.submit({
      payload: {
        runId: run.runId,
        obligationId: item.obligationId,
        stepId: step.stepId,
        expectedRevisions: {
          decisionRevision: run.revisions.decision,
          obligationRevision,
        },
        contractRef: item.contract.ref,
        content:
          type === 'STRUCTURED_VALUE'
            ? { type, fields }
            : { type, statement, ...(Object.keys(fields).length === 0 ? {} : { fields }) },
      },
    });
  };

  return (
    <form
      className="pos-form"
      noValidate
      onSubmit={onSubmit}
      aria-label={t('pos.evidence.submit.form', { title: item.contract.title })}
      data-testid="evidence-submit-form"
      data-obligation={item.obligationKey}
    >
      <h5 className="pos-section__title">
        <Msg id="pos.evidence.submit.title" />
      </h5>
      {types.length > 1 ? (
        <Field label="pos.evidence.submit.type">
          {(ids) => (
            <select
              {...ids}
              className="pos-input"
              name="type"
              value={type}
              onChange={(event) => {
                setType(event.target.value as SubmittableType);
              }}
            >
              {types.map((option) => (
                <option key={option} value={option}>
                  {t(
                    option === 'STRUCTURED_VALUE'
                      ? 'pos.evidence.type.structured'
                      : 'pos.evidence.type.attestation',
                  )}
                </option>
              ))}
            </select>
          )}
        </Field>
      ) : null}
      {steps.length > 1 ? (
        <Field label="pos.evidence.submit.step">
          {(ids) => (
            <select
              {...ids}
              className="pos-input"
              name="stepId"
              value={step?.stepId ?? ''}
              onChange={(event) => {
                setStepId(event.target.value);
              }}
            >
              {steps.map((option) => (
                <option key={option.stepId} value={option.stepId}>
                  {option.nodeId}
                </option>
              ))}
            </select>
          )}
        </Field>
      ) : null}
      {type === 'ATTESTATION' ? (
        <Field label="pos.evidence.submit.statement" hint="pos.evidence.submit.statementHint">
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
      ) : null}
      <fieldset className="pos-field">
        <legend className="pos-field__label">
          <Msg
            id={
              type === 'ATTESTATION'
                ? 'pos.evidence.submit.fieldsOptional'
                : 'pos.evidence.submit.fields'
            }
          />
        </legend>
        <p className="pos-field__hint">
          <Msg id="pos.evidence.submit.fieldsHint" />
        </p>
        {rows.map((row, index) => (
          <div key={row.id} className="pos-field-row" data-row={index}>
            <input
              className="pos-input"
              name={`field-key-${String(index)}`}
              aria-label={t('pos.evidence.submit.fieldName', { n: index + 1 })}
              value={row.key}
              onChange={(event) => {
                setRows(rows.map((r) => (r.id === row.id ? { ...r, key: event.target.value } : r)));
              }}
            />{' '}
            <input
              className="pos-input"
              name={`field-value-${String(index)}`}
              aria-label={t('pos.evidence.submit.fieldValue', { n: index + 1 })}
              value={row.value}
              onChange={(event) => {
                setRows(
                  rows.map((r) => (r.id === row.id ? { ...r, value: event.target.value } : r)),
                );
              }}
            />{' '}
            {rows.length > 1 ? (
              <button
                type="button"
                className="pos-button pos-button--subtle"
                onClick={() => {
                  setRows(rows.filter((r) => r.id !== row.id));
                }}
              >
                <Msg id="pos.evidence.submit.removeField" values={{ n: index + 1 }} />
              </button>
            ) : null}
          </div>
        ))}
        <button
          type="button"
          className="pos-button pos-button--subtle"
          onClick={() => {
            setRows([...rows, emptyRow(nextId)]);
            setNextId(nextId + 1);
          }}
        >
          <Msg id="pos.evidence.submit.addField" />
        </button>
      </fieldset>
      {validation ? (
        <ul id={errorsId} role="alert" className="pos-field__error">
          {submit.error.fieldErrors.map((error) => (
            <li key={`${error.path}:${error.code}`}>
              <code className="pos-code">{error.path}</code>{' '}
              <Msg id={fieldErrorMessageId(error.code)} />
            </li>
          ))}
        </ul>
      ) : (
        <CommandFeedback
          command={submit}
          headingLevel={6}
          onRefresh={onRefresh}
          refreshing={refreshing}
        />
      )}
      <div className="pos-form__actions">
        <button
          type="submit"
          className="pos-button pos-button--primary"
          aria-disabled={incomplete || submit.submitting || undefined}
        >
          <Msg
            id={submit.submitting ? 'pos.evidence.submit.submitting' : 'pos.evidence.submit.action'}
          />
        </button>
      </div>
      {result === undefined ? null : (
        <div role="status" data-testid="evidence-submitted">
          <p>
            <Msg id="pos.evidence.submit.done" values={{ version: result.versionNo }} />
          </p>
          <CheckResults
            checks={result.checks}
            method={result.verificationMethod}
            acceptance={result.acceptance}
            reasonCodes={result.reasonCodes}
          />
        </div>
      )}
    </form>
  );
}
