import { sha256Canonical } from '@procedureos/contracts';
import type { FormDefinition, FormField } from '@procedureos/contracts/work';
import { HumanPolicyError } from './policy-error.js';

type PdlField = {
  readonly key?: unknown;
  readonly type?: unknown;
  readonly values?: unknown;
  readonly required?: unknown;
  readonly label?: unknown;
  readonly help?: unknown;
  readonly validation?: unknown;
  readonly visibleWhen?: unknown;
  readonly fields?: unknown;
};

const SCALAR_TYPES: Readonly<Record<string, FormField['type']>> = {
  string: 'STRING',
  boolean: 'BOOLEAN',
  integer: 'INTEGER',
  decimal: 'DECIMAL',
  datetime_utc: 'DATETIME_UTC',
  enum: 'ENUM',
};

const asRecord = (value: unknown, what: string): Record<string, unknown> => {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) {
    throw new HumanPolicyError('FORM_SHAPE_UNKNOWN', what);
  }
  return value as Record<string, unknown>;
};

function fieldType(field: PdlField): FormField['type'] {
  const type = field.type;
  if (typeof type !== 'string') throw new HumanPolicyError('FORM_FIELD_TYPE_UNKNOWN', 'type');
  const scalar = SCALAR_TYPES[type];
  if (scalar !== undefined) return scalar;
  if (type === 'array<enum>') return 'MULTI_ENUM';
  throw new HumanPolicyError('FORM_FIELD_TYPE_UNKNOWN', type);
}

function constraints(
  field: PdlField,
  type: FormField['type'],
): FormField['constraints'] | undefined {
  const out: Record<string, unknown> = {};
  if (field.validation !== undefined) {
    const v = asRecord(field.validation, 'validation');
    for (const key of ['min', 'max', 'minLength', 'maxLength', 'pattern', 'maxItems']) {
      if (v[key] !== undefined) out[key] = v[key];
    }
    for (const key of Object.keys(v)) {
      if (!['min', 'max', 'minLength', 'maxLength', 'pattern', 'maxItems'].includes(key)) {
        throw new HumanPolicyError('FORM_CONSTRAINT_UNKNOWN', key);
      }
    }
  }
  if (type === 'ENUM' || type === 'MULTI_ENUM') {
    if (!Array.isArray(field.values) || field.values.some((v) => typeof v !== 'string')) {
      throw new HumanPolicyError('FORM_ENUM_VALUES_MISSING');
    }
    out['values'] = field.values;
  }
  return Object.keys(out).length === 0 ? undefined : out;
}

/**
 * A PDL form as a `FormDefinition`. Unknown field types or constraints throw, never guess. Field
 * sensitivity defaults to `INTERNAL`: a PDL form has no per-field sensitivity in schema 1.
 */
export function adaptForm(formId: string, normalized: unknown): FormDefinition {
  const form = asRecord(normalized, 'form');
  const fields = form['fields'];
  if (!Array.isArray(fields) || fields.length === 0) throw new HumanPolicyError('FORM_NO_FIELDS');
  const adapted = fields.map((raw: unknown): FormField => {
    const field = asRecord(raw, 'field') as PdlField;
    if (typeof field.key !== 'string') throw new HumanPolicyError('FORM_FIELD_KEY_MISSING');
    const type = fieldType(field);
    const label = typeof field.label === 'string' && field.label !== '' ? field.label : field.key;
    const built: Record<string, unknown> = {
      key: field.key,
      type,
      labelKey: `pos.form.${formId}.${field.key}.label`,
      labelDefault: label.slice(0, 200),
      required: field.required === true,
      sensitivity: 'INTERNAL',
    };
    if (typeof field.help === 'string') {
      built['helpKey'] = `pos.form.${formId}.${field.key}.help`;
      built['helpDefault'] = field.help;
    }
    if (typeof field.visibleWhen === 'string') built['visibleWhen'] = field.visibleWhen;
    const c = constraints(field, type);
    if (c !== undefined) built['constraints'] = c;
    return built as FormField;
  });
  const keys = new Set(adapted.map((f) => f.key));
  if (keys.size !== adapted.length) throw new HumanPolicyError('FORM_DUPLICATE_FIELD');
  return { schemaVersion: '1', fields: adapted };
}

/** `sha256:` of the canonical form (design §3.1). */
export const formDefinitionHash = (definition: FormDefinition): string =>
  sha256Canonical(definition);
