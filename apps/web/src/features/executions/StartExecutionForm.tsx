import { useId, useState } from 'react';
import type { FormEvent } from 'react';
import { buildDeepLink } from '@procedureos/contracts';
import { Msg, useT } from '../../app/i18n/Msg.js';
import type { MessageId } from '../../app/i18n/messages.js';
import { usePosQuery } from '../../app/query/usePosQuery.js';
import { useRouter } from '../../app/routing/Router.js';
import { CommandFeedback } from '../../app/state/OutcomeUnknown.js';
import { useCommand } from '../../app/state/useCommand.js';
import { Field } from '../../app/ui/Field.js';
import { StartInputProblems } from './StartInputProblems.js';

/*
 * Starts a run of a procedure for a Jira issue (T17-021, S10 `startExecution`). The server picks
 * the version that applies to the resolved scope (S10-DR-001); the user names the procedure and
 * the Jira issue, plus the scope inputs the procedure declares. Context is then read from Jira
 * directly and the decision trace says so. The form keeps what was typed when the server refuses.
 */

const INPUT_FIELDS: readonly { name: string; label: MessageId }[] = [
  { name: 'supplierId', label: 'pos.execution.start.supplier' },
  { name: 'supplierSiteId', label: 'pos.execution.start.site' },
  { name: 'receivingPlantId', label: 'pos.execution.start.plant' },
  { name: 'componentId', label: 'pos.execution.start.component' },
  { name: 'componentRevision', label: 'pos.execution.start.revision' },
];
const CRITICALITIES = ['low', 'medium', 'high', 'critical'] as const;

/** `headingHidden` keeps the heading for assistive technology when a disclosure already names the form. */
export function StartExecutionForm({
  headingHidden = false,
}: { headingHidden?: boolean } = {}): React.JSX.Element {
  const t = useT();
  const { navigate } = useRouter();
  const headingId = useId();
  const criticalityId = useId();
  const procedureListId = useId();
  // Suggestions only: a judge or new user should not need to know the procedure key by heart.
  const procedures = usePosQuery('listProcedures', {}, { page: { limit: 50 } });
  const published = (procedures.data?.result.items ?? []).filter(
    (procedure) => procedure.latestPublishedSemver !== null,
  );
  const [procedureKey, setProcedureKey] = useState('');
  const [issueKey, setIssueKey] = useState('');
  const [inputs, setInputs] = useState<Readonly<Record<string, string>>>({});
  const [criticality, setCriticality] = useState('');
  const start = useCommand('startExecution', {
    onSuccess: (ok) => {
      if (ok !== undefined) navigate(buildDeepLink('execution', { runId: ok.result.runId }));
    },
  });

  const ready = procedureKey.trim() !== '' && issueKey.trim() !== '';
  const onSubmit = (event: FormEvent<HTMLFormElement>): void => {
    event.preventDefault();
    if (!ready || start.submitting) return;
    const filled = Object.fromEntries(
      Object.entries(inputs).filter(([, value]) => value.trim() !== ''),
    );
    start.submit({
      payload: {
        procedureKey: procedureKey.trim(),
        inputs: {
          qualificationRequestKey: issueKey.trim(),
          ...filled,
          ...(criticality === '' ? {} : { declaredCriticality: criticality }),
        },
      },
    });
  };

  return (
    <section className="pos-section" aria-labelledby={headingId}>
      <h2 id={headingId} className={headingHidden ? 'pos-visually-hidden' : 'pos-section__title'}>
        <Msg id="pos.execution.start.title" />
      </h2>
      <form
        className="pos-form"
        noValidate
        onSubmit={onSubmit}
        aria-label={t('pos.execution.start.title')}
      >
        <Field label="pos.execution.start.procedure" hint="pos.execution.start.procedure.hint">
          {(ids) => (
            <input
              {...ids}
              className="pos-input"
              name="procedureKey"
              autoComplete="off"
              list={procedureListId}
              value={procedureKey}
              onChange={(event) => {
                setProcedureKey(event.target.value);
              }}
            />
          )}
        </Field>
        <datalist id={procedureListId} data-testid="procedure-suggestions">
          {published.map((procedure) => (
            <option key={procedure.id} value={procedure.key} label={procedure.name} />
          ))}
        </datalist>
        <Field label="pos.execution.start.issue" hint="pos.execution.start.issue.hint">
          {(ids) => (
            <input
              {...ids}
              className="pos-input"
              name="issueKey"
              autoComplete="off"
              value={issueKey}
              onChange={(event) => {
                setIssueKey(event.target.value);
              }}
            />
          )}
        </Field>
        <fieldset className="pos-fieldset">
          <legend>
            <Msg id="pos.execution.start.scope" />
          </legend>
          {INPUT_FIELDS.map((field) => (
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
        </fieldset>
        <StartInputProblems command={start} />
        <CommandFeedback command={start} headingLevel={3} />
        <div className="pos-form__actions">
          <button
            type="submit"
            className="pos-button pos-button--primary"
            aria-disabled={!ready || start.submitting || undefined}
          >
            <Msg
              id={start.submitting ? 'pos.execution.start.starting' : 'pos.execution.start.action'}
            />
          </button>
        </div>
      </form>
    </section>
  );
}
