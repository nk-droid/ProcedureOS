import { useId, useState } from 'react';
import type { FormEvent } from 'react';
import { Msg, useT } from '../../app/i18n/Msg.js';
import { CommandFeedback } from '../../app/state/OutcomeUnknown.js';
import { useCommand } from '../../app/state/useCommand.js';
import { Disclosure } from '../../app/ui/Disclosure.js';
import { Field } from '../../app/ui/Field.js';
import { StartInputProblems } from '../executions/StartInputProblems.js';
import { useIssueScope } from './issueScope.js';
import { SCOPE_DIMENSIONS } from './scope.js';
import './issue-panel.css';

/** The procedure the demo qualification runs; the user can name another. */
export const DEFAULT_PROCEDURE_KEY = 'manufacturing.scoped-supplier-qualification';

/** The values of the procedure's declared criticality input. */
const CRITICALITIES = ['low', 'medium', 'high', 'critical'] as const;

/**
 * "Start qualification" from the issue (T17-030, S10 `startExecution`): the same command the
 * workspace sends, with the issue's key as `qualificationRequestKey` and the scope inputs the
 * user fills in. The issue ID rides along as `linkedIssueRef`; once the run exists the panel asks
 * the server to record the origin link, which checks that the user can browse the issue
 * (`linkExecutionToIssue`, idempotent). The form keeps what was typed when the server refuses.
 */
export function StartFromIssue({
  issueId,
  issueKey,
  primary = true,
}: {
  issueId: string;
  issueKey: string | undefined;
  /** The one primary button of the view: false once a run exists. */
  primary?: boolean;
}): React.JSX.Element {
  const t = useT();
  const headingId = useId();
  const criticalityId = useId();
  const [criticality, setCriticality] = useState('');
  const [procedureKey, setProcedureKey] = useState(DEFAULT_PROCEDURE_KEY);
  const [inputs, setInputs] = useState<Readonly<Record<string, string>>>({});
  const [editing, setEditing] = useState(false);
  const { scope, loading } = useIssueScope(issueId);
  const values: Readonly<Record<string, string>> = { ...scope, ...inputs };
  const complete = SCOPE_DIMENSIONS.every(({ name }) => (values[name] ?? '').trim() !== '');
  const link = useCommand('linkExecutionToIssue');
  const start = useCommand('startExecution', {
    onSuccess: (ok) => {
      if (ok === undefined) return;
      link.submit({
        payload: { runId: ok.result.runId, jiraIssueId: issueId, linkRole: 'ORIGIN_REQUEST' },
      });
    },
  });

  const ready = procedureKey.trim() !== '' && issueKey !== undefined;
  const busy = start.submitting || link.submitting;
  const onSubmit = (event: FormEvent<HTMLFormElement>): void => {
    event.preventDefault();
    if (!ready || busy) return;
    const filled = Object.fromEntries(
      Object.entries(values).filter(([, value]) => value.trim() !== ''),
    );
    start.submit({
      payload: {
        procedureKey: procedureKey.trim(),
        inputs: {
          qualificationRequestKey: issueKey,
          ...filled,
          ...(criticality === '' ? {} : { declaredCriticality: criticality }),
        },
        linkedIssueRef: { issueId },
      },
    });
  };

  return (
    <section className="pos-section" aria-labelledby={headingId}>
      <h2 id={headingId} className="pos-section__title">
        <Msg id="pos.issuePanel.start.title" />
      </h2>
      <form
        className="pos-form pos-panel-start"
        noValidate
        onSubmit={onSubmit}
        aria-label={t('pos.issuePanel.start.title')}
      >
        <Disclosure summary={<Msg id="pos.issuePanel.start.options" />}>
          <Field label="pos.execution.start.procedure">
            {(ids) => (
              <input
                {...ids}
                className="pos-input"
                name="procedureKey"
                autoComplete="off"
                value={procedureKey}
                onChange={(event) => {
                  setProcedureKey(event.target.value);
                }}
              />
            )}
          </Field>
        </Disclosure>
        <div className="pos-panel-scope">
          {loading ? (
            <p className="pos-panel-muted">
              <Msg id="pos.issuePanel.scope.reading" />
            </p>
          ) : complete && !editing ? (
            <div className="pos-panel-scope__summary" data-testid="scope-summary">
              <span className="pos-panel-scope__label">
                <Msg id="pos.issuePanel.scope.fromIssue" />
              </span>
              <span className="pos-panel-scope__values">
                {SCOPE_DIMENSIONS.map(({ name }) => {
                  const value = values[name] ?? '';
                  return name === 'componentRevision' ? `rev ${value}` : value;
                }).join(' \u00b7 ')}
              </span>
              <button
                type="button"
                className="pos-button pos-button--subtle"
                onClick={() => {
                  setEditing(true);
                }}
              >
                <Msg id="pos.issuePanel.scope.edit" />
              </button>
            </div>
          ) : (
            <div className="pos-panel-scope__fields">
              {SCOPE_DIMENSIONS.map((field) => (
                <Field key={field.name} label={field.label}>
                  {(ids) => (
                    <input
                      {...ids}
                      className="pos-input"
                      name={field.name}
                      autoComplete="off"
                      value={values[field.name] ?? ''}
                      onChange={(event) => {
                        setInputs({ ...inputs, [field.name]: event.target.value });
                      }}
                    />
                  )}
                </Field>
              ))}
            </div>
          )}
          <div className="pos-field">
            <label className="pos-field__label" htmlFor={criticalityId}>
              <Msg id="pos.execution.start.criticality" />
            </label>
            <select
              id={criticalityId}
              className="pos-input"
              name="declaredCriticality"
              value={criticality}
              onChange={(event) => {
                setCriticality(event.target.value);
              }}
            >
              <option value="">{t('pos.execution.start.criticality.none')}</option>
              {CRITICALITIES.map((value) => (
                <option key={value} value={value}>
                  {value}
                </option>
              ))}
            </select>
          </div>
        </div>
        <StartInputProblems command={start} />
        <CommandFeedback command={start} headingLevel={3} />
        <CommandFeedback command={link} headingLevel={3} />
        <div className="pos-panel-start__actions">
          <button
            type="submit"
            className={`pos-button ${primary ? 'pos-button--primary' : 'pos-button--subtle'}`}
            aria-disabled={!ready || busy || undefined}
          >
            <Msg id={busy ? 'pos.issuePanel.start.starting' : 'pos.issuePanel.start.action'} />
          </button>
        </div>
      </form>
    </section>
  );
}
