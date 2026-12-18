import { R1_EVIDENCE_TYPES } from '@procedureos/contracts';
import type { EvidenceType, ExecutionView, RequiredEvidenceItem } from '@procedureos/contracts';

/*
 * Evidence submission helpers (T12-032 thin). R1 takes structured values and attestations only
 * (PRG-DEC-02: no uploads), so other accepted types are not offered here.
 */

export type SubmittableType = (typeof R1_EVIDENCE_TYPES)[number];

/** The accepted types this form can submit. */
export function submittableTypes(item: RequiredEvidenceItem): readonly SubmittableType[] {
  return R1_EVIDENCE_TYPES.filter((type) => item.contract.acceptedTypes.includes(type));
}

export const isSubmittable = (type: EvidenceType): type is SubmittableType =>
  (R1_EVIDENCE_TYPES as readonly string[]).includes(type);

export type FieldKind = 'text' | 'number' | 'list' | 'date';

export type FieldRow = {
  readonly id: number;
  readonly key: string;
  readonly value: string;
  /** How the value is entered; absent means `text`. */
  readonly kind?: FieldKind;
  /** The entries of a `list` row. */
  readonly tags?: readonly string[];
};

type Json = string | number | boolean | Json[] | { [key: string]: Json };

/**
 * A whole number or true/false is sent as that value; anything else (decimals included) as text.
 * A value that starts with `[`, `{` or `"` is JSON, so a list (`["A","B"]`), an object or a text that
 * looks like a number (`"240"`, which a decimal field needs) can be typed; invalid JSON stays text.
 */
export function parseFieldValue(raw: string): Json {
  const text = raw.trim();
  if (/^[[{"]/.test(text)) {
    try {
      return JSON.parse(text) as Json;
    } catch {
      return text;
    }
  }
  if (/^-?\d{1,15}$/.test(text)) return Number(text);
  if (text === 'true') return true;
  if (text === 'false') return false;
  return text;
}

/** A number input's text: a whole number is sent as a number, a decimal as text (as the server takes it). */
function numberValue(raw: string): Json {
  const text = raw.trim();
  return /^-?\d{1,15}$/.test(text) ? Number(text) : text;
}

/** The value a row sends, or undefined when it is empty. */
export function rowValue(row: FieldRow): Json | undefined {
  switch (row.kind ?? 'text') {
    case 'list':
      return (row.tags ?? []).length === 0 ? undefined : [...(row.tags ?? [])];
    case 'number':
      return row.value.trim() === '' ? undefined : numberValue(row.value);
    case 'date': {
      const time = new Date(row.value).getTime();
      return row.value === '' || Number.isNaN(time) ? undefined : new Date(time).toISOString();
    }
    case 'text':
      return row.value.trim() === '' ? undefined : parseFieldValue(row.value);
  }
}

/** The structured fields to send: rows with a name and a value. */
export function structuredFields(rows: readonly FieldRow[]): Record<string, Json> {
  const fields: Record<string, Json> = {};
  for (const row of rows) {
    const key = row.key.trim();
    const value = rowValue(row);
    if (key !== '' && value !== undefined) fields[key] = value;
  }
  return fields;
}

/** The steps that can collect evidence: evidence-collection steps first, then human tasks. */
export function collectingSteps(run: ExecutionView): ExecutionView['activeSteps'] {
  const evidence = run.activeSteps.filter((step) => step.nodeType === 'evidence_collection');
  return evidence.length > 0
    ? evidence
    : run.activeSteps.filter((step) => step.nodeType === 'human_task');
}

export type CollectingStep = {
  readonly stepId: ExecutionView['activeSteps'][number]['stepId'];
  readonly nodeId: string;
};

/**
 * The steps that collect this obligation's evidence: the ones the server names on the obligation
 * (`stepIds`), so the form never guesses. An older answer without them falls back to the run's
 * evidence-collection or human steps.
 */
export function stepsFor(
  item: RequiredEvidenceItem,
  run: ExecutionView,
): readonly CollectingStep[] {
  if (item.stepIds === undefined || item.stepIds.length === 0) return collectingSteps(run);
  return item.stepIds.map((stepId) => ({
    stepId,
    nodeId: run.activeSteps.find((step) => step.stepId === stepId)?.nodeId ?? stepId,
  }));
}

export type GateState = 'SATISFIED' | 'EVIDENCE_MISSING' | 'EVIDENCE_NOT_ACCEPTED';

export function gateState(item: RequiredEvidenceItem): GateState {
  if (item.gate.satisfied) return 'SATISFIED';
  return item.gate.blockReason ?? 'EVIDENCE_MISSING';
}

/** One field of the contract as the server sends it (`contract.fields`). */
export type FormField = NonNullable<RequiredEvidenceItem['contract']['fields']>[number];

/** What is entered for a typed field: a text, or the entries of a list. */
export type TypedValue = { readonly text: string; readonly list: readonly string[] };

const EMPTY_VALUE: TypedValue = { text: '', list: [] };

/** The contract's fields when the server sent any; otherwise the form falls back to free rows. */
export function typedFieldsOf(item: RequiredEvidenceItem): readonly FormField[] {
  return item.contract.fields ?? [];
}

export const isLocked = (field: FormField): boolean =>
  field.defaultSource === 'SCOPE' && typeof field.default === 'string';

export const isFindings = (field: FormField): boolean =>
  field.defaultSource === 'FINDINGS' && Array.isArray(field.default);

/** The values a form starts with: the server's defaults, a lone enum option, an unticked box. */
export function initialValues(fields: readonly FormField[]): Record<string, TypedValue> {
  const values: Record<string, TypedValue> = {};
  for (const field of fields) {
    const [only, ...rest] = field.options ?? [];
    if (typeof field.default === 'string') values[field.name] = { text: field.default, list: [] };
    else if (Array.isArray(field.default)) values[field.name] = { text: '', list: field.default };
    else if (field.valueType === 'enum' && only !== undefined && rest.length === 0)
      values[field.name] = { text: only, list: [] };
    else if (field.valueType === 'boolean') values[field.name] = { text: 'false', list: [] };
  }
  return values;
}

/** The value a typed field sends, in the shape the server validates, or undefined when empty or invalid. */
export function typedValue(field: FormField, value: TypedValue = EMPTY_VALUE): Json | undefined {
  const text = value.text.trim();
  switch (field.valueType) {
    case 'list':
      return value.list.length === 0 ? undefined : [...value.list];
    case 'integer':
      return /^-?\d{1,15}$/.test(text) ? Number(text) : undefined;
    case 'decimal':
      return /^-?\d+(\.\d+)?$/.test(text) ? text : undefined;
    case 'boolean':
      return text === 'true' ? true : text === 'false' ? false : undefined;
    case 'datetime': {
      const time = new Date(text).getTime();
      return text === '' || Number.isNaN(time) ? undefined : new Date(time).toISOString();
    }
    case 'object':
    case 'objectList':
    case 'json':
      try {
        return text === '' ? undefined : (JSON.parse(text) as Json);
      } catch {
        return undefined;
      }
    case 'string':
    case 'text':
    case 'date':
    case 'enum':
      return text === '' ? undefined : text;
  }
}

/** The structured fields to send for the contract's fields: every one with a valid value. */
export function typedPayload(
  fields: readonly FormField[],
  values: Readonly<Record<string, TypedValue>>,
): Record<string, Json> {
  const out: Record<string, Json> = {};
  for (const field of fields) {
    const value = typedValue(field, values[field.name]);
    if (value !== undefined) out[field.name] = value;
  }
  return out;
}

/** The required fields that have no valid value yet. */
export function missingRequired(
  fields: readonly FormField[],
  values: Readonly<Record<string, TypedValue>>,
): readonly FormField[] {
  return fields.filter((f) => f.required && typedValue(f, values[f.name]) === undefined);
}

/** True when the entries include every finding the server defaulted. */
export function coversFindings(
  fields: readonly FormField[],
  values: Readonly<Record<string, TypedValue>>,
): boolean {
  return fields.filter(isFindings).every((f) => {
    const have = values[f.name]?.list ?? [];
    return ((f.default as readonly string[] | undefined) ?? []).every((id) => have.includes(id));
  });
}
