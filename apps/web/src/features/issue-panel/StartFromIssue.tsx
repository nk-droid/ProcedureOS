import { useId, useState } from 'react';
import type { FormEvent } from 'react';
import { Msg, useT } from '../../app/i18n/Msg.js';
import { CommandFeedback } from '../../app/state/OutcomeUnknown.js';
import { useCommand } from '../../app/state/useCommand.js';
import { Field } from '../../app/ui/Field.js';
import { SCOPE_DIMENSIONS } from './scope.js';

/** The procedure the demo qualification runs; the user can name another. */
export const DEFAULT_PROCEDURE_KEY = 'manufacturing.scoped-supplier-qualification';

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
}: {
  issueId: string;
  issueKey: string | undefined;
}): React.JSX.Element {
  const t = useT();
  const headingId = useId();
  const [procedureKey, setProcedureKey] = useState(DEFAULT_PROCEDURE_KEY);
  const [inputs, setInputs] = useState<Readonly<Record<string, string>>>({});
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
      Object.entries(inputs).filter(([, value]) => value.trim() !== ''),
    );
    start.submit({
      payload: {
        procedureKey: procedureKey.trim(),
        inputs: { qualificationRequestKey: issueKey, ...filled },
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
        className="pos-form"
        noValidate
        onSubmit={onSubmit}
        aria-label={t('pos.issuePanel.start.title')}
      >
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
        <fieldset className="pos-fieldset">
          <legend>
            <Msg id="pos.execution.start.scope" />
          </legend>
          {SCOPE_DIMENSIONS.map((field) => (
            <Field key={field.name} label={field.label}>
              {(ids) => (
                <input
                  {...ids}
                  className="pos-input"
                  name={field.name}
                  autoComplete="off"
                  value={inputs[field.name] ?? ''}
                  onChange={(event) => {
                    setInputs({ ...inputs, [field.name]: event.target.value });
                  }}
                />
              )}
            </Field>
          ))}
        </fieldset>
        <CommandFeedback command={start} headingLevel={3} />
        <CommandFeedback command={link} headingLevel={3} />
        <div className="pos-form__actions">
          <button
            type="submit"
            className="pos-button pos-button--primary"
            aria-disabled={!ready || busy || undefined}
          >
            <Msg id={busy ? 'pos.issuePanel.start.starting' : 'pos.issuePanel.start.action'} />
          </button>
        </div>
      </form>
    </section>
  );
}
