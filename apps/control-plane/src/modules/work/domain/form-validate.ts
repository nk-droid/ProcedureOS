import { parseId, parseInstant } from '@procedureos/contracts';
import type { FormDefinition, FormField } from '@procedureos/contracts/work';
import { MAX_STEP_INPUT_BYTES } from '@procedureos/contracts/work';
import { HumanPolicyError } from './policy-error.js';

/** One field error; `code` is a standard field-error code or `CUSTOM:<NAME>` (S02-DR-014). */
export type FormFieldError = {
  readonly path: string;
  readonly code: string;
  readonly message: string;
};

/** Evaluates a form expression (`visibleWhen`, assert) over the run variables and the values. */
export type FormExpressionEvaluator = {
  evaluate(
    expression: string,
    scope: {
      readonly variables: Readonly<Record<string, unknown>>;
      readonly values: Readonly<Record<string, unknown>>;
    },
  ): boolean;
};

export type FormValidation =
  | { readonly ok: true; readonly values: Readonly<Record<string, unknown>> }
  | { readonly ok: false; readonly errors: readonly FormFieldError[] };

const DECIMAL = /^-?(?:0|[1-9]\d*)(?:\.\d+)?$/;
const DATE = /^\d{4}-\d{2}-\d{2}$/;
const ACCOUNT = /^[A-Za-z0-9][A-Za-z0-9:_-]{0,127}$/;
const JIRA_ISSUE = /^[A-Z][A-Z0-9]{1,19}-\d{1,9}$/;
const CONFLUENCE_PAGE = /^\d{1,20}$/;

/** Longest text matched against an author's pattern, which bounds backtracking cost (S11-DR-013). */
const MAX_MATCHED_LENGTH = 4096;
const DEFAULT_MAX_LENGTH = { STRING: 4096, TEXT: 20_000 } as const;

const error = (path: string, code: string, message: string): FormFieldError => ({
  path,
  code,
  message,
});

/** Scaled integer of a decimal string, for exact comparison. */
function scaled(value: string, scale: number): bigint {
  const negative = value.startsWith('-');
  const [whole = '0', fraction = ''] = value.replace('-', '').split('.');
  const magnitude = BigInt(whole + fraction.padEnd(scale, '0'));
  return negative ? -magnitude : magnitude;
}

/** -1, 0 or 1 comparing two decimal strings. */
export function compareDecimal(a: string, b: string): number {
  const scale = Math.max(a.split('.')[1]?.length ?? 0, b.split('.')[1]?.length ?? 0);
  const x = scaled(a, scale);
  const y = scaled(b, scale);
  return x < y ? -1 : x > y ? 1 : 0;
}

const isRealDate = (value: string) =>
  DATE.test(value) && new Date(`${value}T00:00:00.000Z`).toISOString().startsWith(value);

function isEmpty(value: unknown): boolean {
  return value === undefined || value === null || value === '';
}

/** The value as the field's type holds it, or an error for one that does not fit. */
function checkType(field: FormField, value: unknown, path: string): FormFieldError | undefined {
  const mismatch = () => error(path, 'CUSTOM:TYPE_MISMATCH', `${field.key} has the wrong type`);
  switch (field.type) {
    case 'STRING':
    case 'TEXT':
      return typeof value === 'string' ? undefined : mismatch();
    case 'INTEGER':
      return typeof value === 'number' && Number.isSafeInteger(value) ? undefined : mismatch();
    case 'DECIMAL':
      return typeof value === 'string' && DECIMAL.test(value) ? undefined : mismatch();
    case 'BOOLEAN':
    case 'ATTESTATION':
      return typeof value === 'boolean' ? undefined : mismatch();
    case 'ENUM':
      return typeof value === 'string' ? undefined : mismatch();
    case 'MULTI_ENUM':
      return Array.isArray(value) && value.every((v) => typeof v === 'string')
        ? undefined
        : mismatch();
    case 'DATE':
      return typeof value === 'string' && isRealDate(value) ? undefined : mismatch();
    case 'DATETIME_UTC':
      return typeof value === 'string' && parseInstant(value).ok ? undefined : mismatch();
    case 'ACCOUNT':
      return typeof value === 'string' && ACCOUNT.test(value) ? undefined : mismatch();
    case 'JIRA_ISSUE_REF':
      return typeof value === 'string' && JIRA_ISSUE.test(value) ? undefined : mismatch();
    case 'CONFLUENCE_PAGE_REF':
      return typeof value === 'string' && CONFLUENCE_PAGE.test(value) ? undefined : mismatch();
    case 'EVIDENCE_REF':
      return typeof value === 'string' && parseId(value, 'evd').ok ? undefined : mismatch();
  }
}

function checkConstraints(field: FormField, value: unknown, path: string): FormFieldError[] {
  const c = field.constraints ?? {};
  const errors: FormFieldError[] = [];
  const range = (low: boolean) =>
    errors.push(
      error(path, 'CUSTOM:OUT_OF_RANGE', `${field.key} is ${low ? 'below' : 'above'} its range`),
    );
  if (typeof value === 'string' && (field.type === 'STRING' || field.type === 'TEXT')) {
    const max = c.maxLength ?? DEFAULT_MAX_LENGTH[field.type];
    if (value.length > max) errors.push(error(path, 'TOO_BIG', `${field.key} is too long`));
    if (c.minLength !== undefined && value.length < c.minLength) {
      errors.push(error(path, 'TOO_SMALL', `${field.key} is too short`));
    }
    if (c.pattern !== undefined && value.length <= MAX_MATCHED_LENGTH) {
      if (!new RegExp(c.pattern, 'u').test(value)) {
        errors.push(
          error(path, 'CUSTOM:PATTERN_MISMATCH', `${field.key} does not match its pattern`),
        );
      }
    } else if (c.pattern !== undefined) {
      errors.push(
        error(path, 'CUSTOM:PATTERN_MISMATCH', `${field.key} does not match its pattern`),
      );
    }
  }
  if (field.type === 'DECIMAL' && typeof value === 'string') {
    if (c.min !== undefined && compareDecimal(value, c.min) < 0) range(true);
    if (c.max !== undefined && compareDecimal(value, c.max) > 0) range(false);
  }
  if (field.type === 'INTEGER' && typeof value === 'number') {
    if (c.min !== undefined && compareDecimal(String(value), c.min) < 0) range(true);
    if (c.max !== undefined && compareDecimal(String(value), c.max) > 0) range(false);
  }
  if ((field.type === 'DATE' || field.type === 'DATETIME_UTC') && typeof value === 'string') {
    if (c.min !== undefined && value < c.min) range(true);
    if (c.max !== undefined && value > c.max) range(false);
  }
  const allowed = c.values;
  if (field.type === 'ENUM' && typeof value === 'string' && allowed !== undefined) {
    if (!allowed.includes(value)) {
      errors.push(error(path, 'CUSTOM:NOT_IN_ENUM', `${field.key} is not an allowed value`));
    }
  }
  if (field.type === 'MULTI_ENUM' && Array.isArray(value)) {
    if (allowed !== undefined && value.some((v) => !allowed.includes(v as string))) {
      errors.push(
        error(path, 'CUSTOM:NOT_IN_ENUM', `${field.key} has a value that is not allowed`),
      );
    }
    if (c.maxItems !== undefined && value.length > c.maxItems) {
      errors.push(error(path, 'TOO_BIG', `${field.key} has too many items`));
    }
  }
  return errors;
}

/**
 * Validates submitted values against a form (T11-005 core): unknown keys, visibility, required
 * fields, types, constraints, attestations and asserts. Pure; expressions go through the injected
 * evaluator, and a form that needs one without it throws {@link HumanPolicyError}. Errors never
 * echo submitted values.
 */
export function validateForm(
  values: Readonly<Record<string, unknown>>,
  definition: FormDefinition,
  env: {
    readonly variables: Readonly<Record<string, unknown>>;
    readonly evaluator?: FormExpressionEvaluator;
  },
): FormValidation {
  const errors: FormFieldError[] = [];
  if (JSON.stringify(values).length > MAX_STEP_INPUT_BYTES) {
    return { ok: false, errors: [error('', 'PAYLOAD_TOO_LARGE', 'The submission is too large')] };
  }
  const needsEvaluator =
    (definition.asserts?.length ?? 0) > 0 ||
    definition.fields.some((f) => f.visibleWhen !== undefined);
  if (needsEvaluator && env.evaluator === undefined) {
    throw new HumanPolicyError('FORM_EVALUATOR_UNAVAILABLE');
  }
  const known = new Set(definition.fields.map((f) => f.key));
  for (const key of Object.keys(values)) {
    if (!known.has(key)) errors.push(error(key, 'UNRECOGNIZED_KEY', `${key} is not a field`));
  }
  const accepted: Record<string, unknown> = {};
  for (const field of definition.fields) {
    const value = values[field.key];
    const present = !isEmpty(value);
    const visible =
      field.visibleWhen === undefined ||
      (env.evaluator?.evaluate(field.visibleWhen, { variables: env.variables, values }) ?? true);
    if (!visible) {
      if (present) {
        errors.push(error(field.key, 'CUSTOM:FIELD_NOT_VISIBLE', `${field.key} is not visible`));
      }
      continue;
    }
    if (!present) {
      if (field.required) errors.push(error(field.key, 'REQUIRED', `${field.key} is required`));
      continue;
    }
    const typeError = checkType(field, value, field.key);
    if (typeError !== undefined) {
      errors.push(typeError);
      continue;
    }
    if (field.type === 'ATTESTATION' && value !== true) {
      if (field.required) {
        errors.push(
          error(field.key, 'CUSTOM:ATTESTATION_REQUIRED', `${field.key} must be attested`),
        );
      }
      continue;
    }
    const constraintErrors = checkConstraints(field, value, field.key);
    errors.push(...constraintErrors);
    if (constraintErrors.length === 0) accepted[field.key] = value;
  }
  if (errors.length === 0) {
    for (const rule of definition.asserts ?? []) {
      if (
        env.evaluator?.evaluate(rule.expr, { variables: env.variables, values: accepted }) === false
      ) {
        errors.push(error('', 'CUSTOM:ASSERT_FAILED', rule.messageKey));
      }
    }
  }
  return errors.length === 0 ? { ok: true, values: accepted } : { ok: false, errors };
}
