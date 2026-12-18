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
