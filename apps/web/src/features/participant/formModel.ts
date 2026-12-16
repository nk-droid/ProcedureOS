import type { FieldError } from '@procedureos/contracts';
import type { FormDefinition, FormField } from '@procedureos/contracts/work';
import type { MessageId } from '../../app/i18n/messages.js';
import { fieldErrorMessageId } from '../../app/state/fieldErrors.js';

/*
 * The participant form (S11 `FormDefinition`) as plain values: what the user typed, what is sent as
 * `completeStep` inputs, and the server's `recordStepInputs` field errors as messages next to the
 * fields they name. The form never decides validity: it only shapes what the user typed (D-23: a
 * decimal travels as text, an integer as a number), and the server answers.
 */

export type FieldValue = string | boolean | readonly string[];
export type FormValues = Readonly<Record<string, FieldValue>>;

export function initialValues(definition: FormDefinition): FormValues {
  const values: Record<string, FieldValue> = {};
  for (const field of definition.fields) {
    switch (field.type) {
      case 'BOOLEAN':
      case 'ATTESTATION':
        values[field.key] = false;
        break;
      case 'MULTI_ENUM':
        values[field.key] = [];
        break;
      case 'STRING':
      case 'TEXT':
      case 'INTEGER':
      case 'DECIMAL':
      case 'ENUM':
      case 'DATE':
      case 'DATETIME_UTC':
      case 'ACCOUNT':
      case 'JIRA_ISSUE_REF':
      case 'CONFLUENCE_PAGE_REF':
      case 'EVIDENCE_REF':
        values[field.key] = '';
        break;
    }
  }
  return values;
}

type InputValue = string | number | boolean | string[];

function inputOf(field: FormField, value: FieldValue): InputValue | undefined {
  if (typeof value === 'boolean') {
    // An unchecked attestation is "not attested", never a recorded `false`.
    return field.type === 'ATTESTATION' && !value ? undefined : value;
  }
  if (typeof value !== 'string') return value.length === 0 ? undefined : [...value];
  const text = value.trim();
  if (text === '') return undefined;
  // A whole number is sent as a number; anything else stays text for the server to refuse.
  if (field.type === 'INTEGER' && /^-?\d{1,15}$/.test(text)) return Number(text);
  return field.type === 'TEXT' ? value : text;
}

/** The inputs to send: only fields the user filled in. */
export function toInputs(
  definition: FormDefinition,
  values: FormValues,
): Record<string, InputValue> {
  const inputs: Record<string, InputValue> = {};
  for (const field of definition.fields) {
    const value = values[field.key];
    if (value === undefined) continue;
    const input = inputOf(field, value);
    if (input !== undefined) inputs[field.key] = input;
  }
  return inputs;
}

/** Owner codes of `recordStepInputs` (S11 form validation) the UI words itself. */
const FORM_CODE_MESSAGES: Readonly<Record<string, MessageId>> = {
  'CUSTOM:TYPE_MISMATCH': 'pos.task.field.typeMismatch',
  'CUSTOM:OUT_OF_RANGE': 'pos.task.field.outOfRange',
  'CUSTOM:PATTERN_MISMATCH': 'pos.task.field.patternMismatch',
  'CUSTOM:NOT_IN_ENUM': 'pos.task.field.notInEnum',
  'CUSTOM:FIELD_NOT_VISIBLE': 'pos.task.field.notVisible',
  'CUSTOM:ATTESTATION_REQUIRED': 'pos.task.field.attestationRequired',
  'CUSTOM:ASSERT_FAILED': 'pos.task.field.assertFailed',
};

const PREFIXES = ['payload.inputs.', 'inputs.', 'payload.'] as const;

export type FormErrors = {
  /** The first error per field key. */
  readonly byField: Readonly<Partial<Record<string, MessageId>>>;
  /** Errors that name no field of the form (a form-level rule, too large). */
  readonly general: readonly MessageId[];
};

/** Maps field errors to the form's fields; unknown paths go to the general list. */
export function formErrors(definition: FormDefinition, errors: readonly FieldError[]): FormErrors {
  const keys = new Set(definition.fields.map((field) => field.key));
  const byField: Partial<Record<string, MessageId>> = {};
  const general: MessageId[] = [];
  for (const error of errors) {
    const message = FORM_CODE_MESSAGES[error.code] ?? fieldErrorMessageId(error.code);
    let path: string = error.path;
    for (const prefix of PREFIXES) {
      if (path.startsWith(prefix)) {
        path = path.slice(prefix.length);
        break;
      }
    }
    const key = /^[A-Za-z0-9_-]+/.exec(path)?.[0];
    if (key !== undefined && keys.has(key)) byField[key] ??= message;
    else if (!general.includes(message)) general.push(message);
  }
  return { byField, general };
}
