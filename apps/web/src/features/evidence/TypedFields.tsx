import { useId } from 'react';
import { useQuery } from '@tanstack/react-query';
import { getJiraIssueKey } from '../../app/bridge/forge.js';
import { Msg, useT } from '../../app/i18n/Msg.js';
import { useHumanize } from '../../app/ui/humanize.js';
import { TagInput } from './TagInput.js';
import { isFindings, isLocked } from './evidenceModel.js';
import type { FormField, TypedValue } from './evidenceModel.js';

/*
 * The contract's fields as labelled, typed inputs. Fields the run already knows (its scope) are one
 * locked line; the finding references are cards, all ticked. The values keep the shapes the server
 * validates (see `typedPayload`).
 */

const TEXT_ROWS = 3;
const STRUCTURED_ROWS = 8;

/** The text re-indented when it parses as JSON; otherwise left exactly as typed. */
function tidyJson(text: string): string | undefined {
  if (text.trim() === '') return undefined;
  try {
    return JSON.stringify(JSON.parse(text) as unknown, null, 2);
  } catch {
    return undefined;
  }
}

/** A finding reference as the Jira issue key when Jira returns one, else the bare number. */
function FindingRef({ reference }: { reference: string }): React.JSX.Element {
  const issueId = reference.replace(/^jira:issue:/, '');
  const key = useQuery({
    queryKey: ['jira-issue-key', issueId] as const,
    queryFn: async () => (await getJiraIssueKey(issueId)) ?? null,
    staleTime: Infinity,
    retry: false,
  });
  return <span className="pos-finding-card__ref">{key.data ?? `#${issueId}`}</span>;
}

function FieldControl({
  field,
  value,
  onChange,
}: {
  field: FormField;
  value: TypedValue;
  onChange: (next: TypedValue) => void;
}): React.JSX.Element {
  const t = useT();
  const humanize = useHumanize();
  const id = useId();
  const label = humanize(field.name);
  const setText = (text: string): void => {
    onChange({ ...value, text });
  };
  if (isFindings(field)) {
    const known = (field.default as readonly string[] | undefined) ?? [];
    return (
      <fieldset className="pos-field pos-typed__wide" data-field={field.name}>
        <legend className="pos-field__label">{label}</legend>
        <p className="pos-field__hint">
          <Msg id="pos.evidence.typed.findingsHint" />
        </p>
        <div className="pos-finding-cards">
          {known.map((ref) => {
            const checked = value.list.includes(ref);
            return (
              <label
                key={ref}
                className={`pos-finding-card${checked ? ' pos-finding-card--on' : ''}`}
              >
                <input
                  type="checkbox"
                  checked={checked}
                  onChange={() => {
                    onChange({
                      ...value,
                      list: checked ? value.list.filter((r) => r !== ref) : [...value.list, ref],
                    });
                  }}
                />
                <FindingRef reference={ref} />
              </label>
            );
          })}
        </div>
      </fieldset>
    );
  }
  if (field.valueType === 'list') {
    return (
      <div
        className="pos-field pos-typed__wide"
        role="group"
        aria-label={label}
        data-field={field.name}
      >
        <span className="pos-field__label">{label}</span>
        <TagInput
          label={label}
          tags={value.list}
          onChange={(list) => {
            onChange({ ...value, list });
          }}
        />
      </div>
    );
  }
  if (field.valueType === 'enum') {
    return (
      <div className="pos-field" role="radiogroup" aria-label={label} data-field={field.name}>
        <span className="pos-field__label">{label}</span>
        <div className="pos-segmented">
          {(field.options ?? []).map((option) => (
            <label
              key={option}
              className={`pos-segmented__option${value.text === option ? ' pos-segmented__option--on' : ''}`}
            >
              <input
                type="radio"
                name={`${id}-${field.name}`}
                checked={value.text === option}
                onChange={() => {
                  setText(option);
                }}
              />
              {humanize(option)}
            </label>
          ))}
        </div>
      </div>
    );
  }
  if (field.valueType === 'boolean') {
    return (
      <label className="pos-field pos-typed__check" data-field={field.name}>
        <input
          type="checkbox"
          checked={value.text === 'true'}
          onChange={(event) => {
            setText(event.target.checked ? 'true' : 'false');
          }}
        />
        <span className="pos-field__label">{label}</span>
      </label>
    );
  }
  const structured =
    field.valueType === 'object' || field.valueType === 'objectList' || field.valueType === 'json';
  const multiline = field.valueType === 'text' || structured;
  const type =
    field.valueType === 'datetime'
      ? 'datetime-local'
      : field.valueType === 'date'
        ? 'date'
        : field.valueType === 'integer'
          ? 'number'
          : 'text';
  return (
    <div className={`pos-field${multiline ? ' pos-typed__wide' : ''}`} data-field={field.name}>
      <label className="pos-field__label" htmlFor={id}>
        {label}
        {field.required ? null : (
          <span className="pos-field__optional"> {t('pos.evidence.typed.optional')}</span>
        )}
      </label>
      {multiline ? (
        <textarea
          id={id}
          className={structured ? 'pos-input pos-input--code' : 'pos-input'}
          name={field.name}
          rows={structured ? STRUCTURED_ROWS : TEXT_ROWS}
          {...(structured ? { spellCheck: false } : {})}
          {...(field.maxLength === undefined ? {} : { maxLength: field.maxLength })}
          value={value.text}
          onChange={(event) => {
            setText(event.target.value);
          }}
          onBlur={() => {
            // Valid JSON is laid out one property per line so it can be read back before submitting.
            if (!structured) return;
            const tidy = tidyJson(value.text);
            if (tidy !== undefined && tidy !== value.text) setText(tidy);
          }}
        />
      ) : (
        <input
          id={id}
          className="pos-input"
          name={field.name}
          type={type}
          {...(field.valueType === 'decimal' ? { inputMode: 'decimal' as const } : {})}
          {...(field.maxLength === undefined ? {} : { maxLength: field.maxLength })}
          value={value.text}
          onChange={(event) => {
            setText(event.target.value);
          }}
        />
      )}
      {structured ? (
        <p className="pos-field__hint">
          <Msg id="pos.evidence.typed.jsonHint" />
        </p>
      ) : null}
    </div>
  );
}

export function TypedFields({
  fields,
  values,
  onChange,
}: {
  fields: readonly FormField[];
  values: Readonly<Record<string, TypedValue>>;
  onChange: (name: string, next: TypedValue) => void;
}): React.JSX.Element {
  const humanize = useHumanize();
  const locked = fields.filter(isLocked);
  const entered = fields.filter((f) => !isLocked(f));
  return (
    <div className="pos-typed" data-testid="evidence-typed-fields">
      {locked.length === 0 ? null : (
        <p className="pos-scope-line pos-typed__wide" data-testid="evidence-locked">
          <span className="pos-scope-line__note">
            <Msg id="pos.evidence.submit.scopeNote" />
          </span>
          <span>{locked.map((f) => `${humanize(f.name)}: ${String(f.default)}`).join(' · ')}</span>
        </p>
      )}
      {entered.map((field) => (
        <FieldControl
          key={field.name}
          field={field}
          value={values[field.name] ?? { text: '', list: [] }}
          onChange={(next) => {
            onChange(field.name, next);
          }}
        />
      ))}
    </div>
  );
}
