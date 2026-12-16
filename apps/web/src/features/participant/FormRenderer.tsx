import { useId } from 'react';
import type { FormDefinition, FormField } from '@procedureos/contracts/work';
import { Msg } from '../../app/i18n/Msg.js';
import type { MessageId } from '../../app/i18n/messages.js';
import type { FieldValue, FormErrors, FormValues } from './formModel.js';

/*
 * Renders an S11 form definition (T17-022 `FormRenderer`, thin): every field type, required marks,
 * hints and the server's field errors next to the field (`aria-invalid`, `aria-describedby`). The
 * field labels are the procedure author's text (`labelDefault`), which is data, not UI chrome.
 */

type FieldProps = {
  field: FormField;
  value: FieldValue;
  error: MessageId | undefined;
  disabled: boolean;
  onChange: (value: FieldValue) => void;
};

function describedBy(...ids: (string | undefined)[]): string | undefined {
  const present = ids.filter((id) => id !== undefined);
  return present.length === 0 ? undefined : present.join(' ');
}

function Control({
  field,
  value,
  disabled,
  onChange,
  id,
  invalid,
  describedById,
}: Omit<FieldProps, 'error'> & {
  id: string;
  invalid: boolean;
  describedById: string | undefined;
}) {
  const common = {
    id,
    name: field.key,
    disabled,
    'aria-invalid': invalid || undefined,
    'aria-describedby': describedById,
    'aria-required': field.required || undefined,
  };
  switch (field.type) {
    case 'TEXT':
      return (
        <textarea
          {...common}
          className="pos-input"
          rows={4}
          value={typeof value === 'string' ? value : ''}
          onChange={(event) => {
            onChange(event.target.value);
          }}
        />
      );
    case 'ENUM':
      return (
        <select
          {...common}
          className="pos-input"
          value={typeof value === 'string' ? value : ''}
          onChange={(event) => {
            onChange(event.target.value);
          }}
        >
          <option value="" />
          {(field.constraints?.values ?? []).map((option) => (
            <option key={option} value={option}>
              {option}
            </option>
          ))}
        </select>
      );
    case 'BOOLEAN':
    case 'ATTESTATION':
      return (
        <input
          {...common}
          type="checkbox"
          checked={value === true}
          onChange={(event) => {
            onChange(event.target.checked);
          }}
        />
      );
    case 'INTEGER':
    case 'DECIMAL':
      return (
        <input
          {...common}
          className="pos-input"
          type="text"
          inputMode={field.type === 'INTEGER' ? 'numeric' : 'decimal'}
          value={typeof value === 'string' ? value : ''}
          onChange={(event) => {
            onChange(event.target.value);
          }}
        />
      );
    case 'DATE':
      return (
        <input
          {...common}
          className="pos-input"
          type="date"
          value={typeof value === 'string' ? value : ''}
          onChange={(event) => {
            onChange(event.target.value);
          }}
        />
      );
    case 'MULTI_ENUM':
    case 'STRING':
    case 'DATETIME_UTC':
    case 'ACCOUNT':
    case 'JIRA_ISSUE_REF':
    case 'CONFLUENCE_PAGE_REF':
    case 'EVIDENCE_REF':
      return (
        <input
          {...common}
          className="pos-input"
          type="text"
          value={typeof value === 'string' ? value : ''}
          onChange={(event) => {
            onChange(event.target.value);
          }}
        />
      );
  }
}

function MultiEnum({ field, value, disabled, error, onChange }: FieldProps): React.JSX.Element {
  const legendId = useId();
  const errorId = `${legendId}-error`;
  const chosen = Array.isArray(value) ? (value as readonly string[]) : [];
  return (
    <fieldset
      className="pos-field"
      aria-describedby={error === undefined ? undefined : errorId}
      disabled={disabled}
    >
      <legend className="pos-field__label">
        {field.labelDefault}
        {field.required ? <RequiredMark /> : null}
      </legend>
      {(field.constraints?.values ?? []).map((option) => (
        <label key={option} className="pos-checkbox">
          <input
            type="checkbox"
            name={field.key}
            value={option}
            checked={chosen.includes(option)}
            onChange={(event) => {
              onChange(
                event.target.checked ? [...chosen, option] : chosen.filter((v) => v !== option),
              );
            }}
          />{' '}
          {option}
        </label>
      ))}
      {error === undefined ? null : (
        <p id={errorId} className="pos-field__error">
          <Msg id={error} />
        </p>
      )}
    </fieldset>
  );
}

function RequiredMark(): React.JSX.Element {
  return (
    <>
      {' '}
      <Msg id="pos.task.field.required" />
    </>
  );
}

function FormFieldRow({ field, value, error, disabled, onChange }: FieldProps): React.JSX.Element {
  const id = useId();
  const hintId = `${id}-hint`;
  const errorId = `${id}-error`;
  if (field.type === 'MULTI_ENUM') {
    return <MultiEnum {...{ field, value, error, disabled, onChange }} />;
  }
  const hint = field.helpDefault;
  return (
    <div className="pos-field" data-field={field.key}>
      <label className="pos-field__label" htmlFor={id}>
        {field.labelDefault}
        {field.required ? <RequiredMark /> : null}
      </label>
      <Control
        {...{ field, value, disabled, onChange, id }}
        invalid={error !== undefined}
        describedById={describedBy(
          hint === undefined ? undefined : hintId,
          error === undefined ? undefined : errorId,
        )}
      />
      {hint === undefined ? null : (
        <p id={hintId} className="pos-field__hint">
          {hint}
        </p>
      )}
      {error === undefined ? null : (
        <p id={errorId} className="pos-field__error" role="alert">
          <Msg id={error} />
        </p>
      )}
    </div>
  );
}

export type FormRendererProps = {
  definition: FormDefinition;
  values: FormValues;
  errors: FormErrors;
  disabled: boolean;
  onChange: (key: string, value: FieldValue) => void;
};

export function FormRenderer({
  definition,
  values,
  errors,
  disabled,
  onChange,
}: FormRendererProps): React.JSX.Element {
  return (
    <>
      {definition.fields.map((field) => (
        <FormFieldRow
          key={field.key}
          field={field}
          value={values[field.key] ?? ''}
          error={errors.byField[field.key]}
          disabled={disabled}
          onChange={(value) => {
            onChange(field.key, value);
          }}
        />
      ))}
    </>
  );
}
