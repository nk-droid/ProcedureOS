import { useId, useState } from 'react';
import type { FormEvent } from 'react';
import type {
  EvidenceSubmissionResult,
  ExecutionView,
  RequiredEvidenceItem,
} from '@procedureos/contracts';
import { Msg, useT } from '../../app/i18n/Msg.js';
import type { MessageId } from '../../app/i18n/messages.js';
import { ExampleButton } from '../../app/sample/ExampleButton.js';
import { sampleEvidenceExamples } from '../../app/sample/sampleExamples.js';
import { fieldErrorMessageId } from '../../app/state/fieldErrors.js';
import { CommandFeedback } from '../../app/state/OutcomeUnknown.js';
import { useCommand } from '../../app/state/useCommand.js';
import { Field } from '../../app/ui/Field.js';
import { useHumanize } from '../../app/ui/humanize.js';
import { CheckResults } from './CheckResults.js';
import { TagInput } from './TagInput.js';
import './choice.css';
import './evidence.css';
import { TypedFields } from './TypedFields.js';
import {
  coversFindings,
  initialValues,
  isFindings,
  isLocked,
  missingRequired,
  stepsFor,
  structuredFields,
  submittableTypes,
  typedFieldsOf,
  typedPayload,
} from './evidenceModel.js';
import type { FieldKind, FieldRow, SubmittableType, TypedValue } from './evidenceModel.js';

/*
 * Submits structured or attestation evidence for one obligation (T12-032 thin, S12 `submitEvidence`).
 * The server judges the evidence: the form shows its answer (checks, method, acceptance, gate
 * reasons) and never computes acceptance. Input stays after any rejection.
 */

const KIND_LABELS: Readonly<Record<FieldKind, MessageId>> = {
  text: 'pos.evidence.kind.text',
  number: 'pos.evidence.kind.number',
  list: 'pos.evidence.kind.list',
  date: 'pos.evidence.kind.date',
};
const KINDS = Object.keys(KIND_LABELS) as readonly FieldKind[];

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
  const humanize = useHumanize();
  const types = submittableTypes(item);
  const steps = stepsFor(item, run);
  const [type, setType] = useState<SubmittableType>(types[0] ?? 'STRUCTURED_VALUE');
  const [stepId, setStepId] = useState(steps[0]?.stepId ?? '');
  const [rows, setRows] = useState<readonly FieldRow[]>([emptyRow(0)]);
  const [nextId, setNextId] = useState(1);
  const typed = typedFieldsOf(item);
  const [values, setValues] = useState<Readonly<Record<string, TypedValue>>>(() =>
    initialValues(typed),
  );
  const [statement, setStatement] = useState('');
  const [result, setResult] = useState<EvidenceSubmissionResult | undefined>(undefined);
  const submit = useCommand('submitEvidence', {
    onSuccess: (ok) => {
      if (ok === undefined) return;
      setResult(ok.result);
      setRows([emptyRow(nextId)]);
      setValues(initialValues(typed));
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
  const hasTyped = typed.length > 0;
  const fields = hasTyped ? typedPayload(typed, values) : structuredFields(rows);
  const examples = Object.entries(sampleEvidenceExamples(run.scopeDimensions ?? {})).filter(
    ([name]) => typed.some((field) => field.name === name),
  );
  const missing = hasTyped ? missingRequired(typed, values) : [];
  const incomplete =
    step === undefined ||
    (type === 'STRUCTURED_VALUE'
      ? hasTyped
        ? missing.length > 0
        : Object.keys(fields).length === 0
      : statement.trim() === '');
  const scopeParts = Object.values(run.scopeDimensions ?? {});
  const checks: readonly { id: MessageId; pass: boolean }[] = [
    type === 'STRUCTURED_VALUE'
      ? hasTyped
        ? { id: 'pos.evidence.preview.required', pass: missing.length === 0 }
        : { id: 'pos.evidence.preview.values', pass: Object.keys(fields).length > 0 }
      : { id: 'pos.evidence.preview.statement', pass: statement.trim() !== '' },
    ...(typed.some(isFindings)
      ? [{ id: 'pos.evidence.preview.findings' as const, pass: coversFindings(typed, values) }]
      : []),
    { id: 'pos.evidence.preview.step', pass: step !== undefined },
    { id: 'pos.evidence.preview.scope', pass: scopeParts.length > 0 || run.scope !== undefined },
  ];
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
      className="pos-form pos-wideform"
      noValidate
      onSubmit={onSubmit}
      aria-label={t('pos.evidence.submit.form', { title: item.contract.title })}
      data-testid="evidence-submit-form"
      data-obligation={item.obligationKey}
    >
      <div className="pos-evidence-form">
        <div className="pos-evidence-form__main">
          <h5 className="pos-section__title">
            <Msg id="pos.evidence.submit.title" />
          </h5>
          {scopeParts.length === 0 || typed.some(isLocked) ? null : (
            <p className="pos-scope-line" data-testid="evidence-scope">
              <span>{scopeParts.join(' · ')}</span>
              <span className="pos-scope-line__note">
                <Msg id="pos.evidence.submit.scopeNote" />
              </span>
            </p>
          )}
          <div className="pos-typed">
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
                        {humanize(option.nodeId)}
                      </option>
                    ))}
                  </select>
                )}
              </Field>
            ) : null}
          </div>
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
          {examples.length === 0 ? null : (
            <ExampleButton
              onUse={() => {
                setValues((current) => ({ ...current, ...Object.fromEntries(examples) }));
              }}
            />
          )}
          {hasTyped ? (
            <TypedFields
              fields={typed}
              values={values}
              onChange={(name, next) => {
                setValues((current) => ({ ...current, [name]: next }));
              }}
            />
          ) : (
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
              {rows.map((row, index) => {
                const kind = row.kind ?? 'text';
                const patch = (change: Partial<FieldRow>): void => {
                  setRows(rows.map((r) => (r.id === row.id ? { ...r, ...change } : r)));
                };
                const valueLabel = t('pos.evidence.submit.fieldValue', { n: index + 1 });
                return (
                  <div key={row.id} className="pos-value-row" data-row={index}>
                    <input
                      className="pos-input"
                      name={`field-key-${String(index)}`}
                      aria-label={t('pos.evidence.submit.fieldName', { n: index + 1 })}
                      value={row.key}
                      onChange={(event) => {
                        patch({ key: event.target.value });
                      }}
                    />
                    <select
                      className="pos-input"
                      aria-label={t('pos.evidence.submit.fieldKind', { n: index + 1 })}
                      value={kind}
                      onChange={(event) => {
                        patch({ kind: event.target.value as FieldKind });
                      }}
                    >
                      {KINDS.map((option) => (
                        <option key={option} value={option}>
                          {t(KIND_LABELS[option])}
                        </option>
                      ))}
                    </select>
                    {kind === 'list' ? (
                      <TagInput
                        label={valueLabel}
                        tags={row.tags ?? []}
                        onChange={(tags) => {
                          patch({ tags });
                        }}
                      />
                    ) : (
                      <input
                        className="pos-input"
                        name={`field-value-${String(index)}`}
                        type={
                          kind === 'number' ? 'number' : kind === 'date' ? 'datetime-local' : 'text'
                        }
                        {...(kind === 'number' ? { step: 'any' } : {})}
                        aria-label={valueLabel}
                        value={row.value}
                        onChange={(event) => {
                          patch({ value: event.target.value });
                        }}
                      />
                    )}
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
                );
              })}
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
          )}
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
                id={
                  submit.submitting
                    ? 'pos.evidence.submit.submitting'
                    : 'pos.evidence.submit.action'
                }
              />
            </button>
          </div>
        </div>
        <aside className="pos-checks-panel" data-testid="evidence-preview">
          <h5 className="pos-eyebrow">
            <Msg id="pos.evidence.preview.title" />
          </h5>
          <ul className="pos-checks-panel__list">
            {checks.map((check) => (
              <li
                key={check.id}
                className={`pos-checks-panel__item pos-checks-panel__item--${check.pass ? 'pass' : 'todo'}`}
                data-pass={String(check.pass)}
              >
                <span className="pos-checks-panel__mark" aria-hidden="true">
                  {check.pass ? '\u2713' : '\u25CB'}
                </span>
                <Msg id={check.id} />
              </li>
            ))}
          </ul>
          <p className="pos-help">
            <Msg id="pos.evidence.preview.note" />
          </p>
        </aside>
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
