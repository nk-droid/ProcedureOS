import type {
  AppliedDefault,
  FactFieldValue,
  FactSchemaV1,
  FactState,
  Instant,
  OptionalDefault,
} from '@procedureos/contracts';
import { collectIds, deriveFields } from './deriver/derive.js';
import type { DeriveInput } from './deriver/derive.js';
import type { DerivedField, SourceEvidence } from './deriver/types.js';
import { gateField, isFresh } from './gating.js';

/**
 * The state fold and fact evaluation (S05 design §5.3, S05-DR-101 – -105). Precedence is
 * conflict > unknown > stale > known. `known` needs every `knownRequires.nonNullFields` field
 * non-null, every source behind them complete within its declared scope and fresh, and the scope
 * resolved. Every contributing reason is kept, not only the winning one (S05-DR-103).
 */

const RANK: Readonly<Record<FactState, number>> = { known: 0, stale: 1, unknown: 2, conflict: 3 };

/** The worst of the states; `known` for none. */
export function worstState(states: readonly FactState[]): FactState {
  return states.reduce<FactState>((worst, s) => (RANK[s] > RANK[worst] ? s : worst), 'known');
}

const COVERAGE_REASON: Readonly<Record<string, string>> = {
  PARTIAL: 'SOURCE_PARTIAL',
  UNAVAILABLE: 'SOURCE_UNAVAILABLE',
  ACCESS_LIMITED: 'SOURCE_ACCESS_LIMITED',
  UNSUPPORTED: 'SOURCE_UNSUPPORTED',
  UNKNOWN: 'SOURCE_UNKNOWN',
};

/** Source keys behind the fields `known` requires. */
export function requiredSourcesOf(schema: FactSchemaV1): string[] {
  const keys = schema.knownRequires.nonNullFields.flatMap((f) => {
    const spec = schema.fieldSources[f];
    return Array.isArray(spec) ? spec : [];
  });
  return [...new Set(keys)];
}

export function foldFact(
  schema: FactSchemaV1,
  fields: ReadonlyMap<string, DerivedField>,
  sources: Readonly<Record<string, SourceEvidence>>,
  scopeResolved: boolean,
  now: Instant,
): { state: FactState; reasons: string[] } {
  const reasons: string[] = [];
  let conflict = false;
  let unknown = false;
  let stale = false;
  for (const [, field] of fields) {
    if (field.valueState === 'NULL_CONFLICT') {
      conflict = true;
      reasons.push(...field.reasons);
    }
  }
  for (const name of schema.knownRequires.nonNullFields) {
    const field = fields.get(name);
    if (field === undefined) {
      unknown = true;
      reasons.push(`SOURCE_UNKNOWN:${name}`);
      continue;
    }
    if (field.valueState === 'NULL_UNKNOWN') unknown = true;
    if (field.valueState === 'NULL_STALE') stale = true;
    reasons.push(...field.reasons);
  }
  for (const key of requiredSourcesOf(schema)) {
    const evidence = sources[key];
    if (evidence === undefined) {
      unknown = true;
      reasons.push(`SOURCE_UNKNOWN:${key}`);
      continue;
    }
    if (evidence.coverage !== 'COMPLETE_WITHIN_DECLARED_SCOPE') {
      unknown = true;
      reasons.push(`${COVERAGE_REASON[evidence.coverage] ?? 'SOURCE_UNKNOWN'}:${key}`);
      for (const r of evidence.reasons) reasons.push(`${r}:${key}`);
    }
    if (!isFresh(evidence.freshUntil, now)) {
      stale = true;
      reasons.push(`FRESHNESS_EXCEEDED:${key}`);
    }
  }
  if (!scopeResolved) {
    unknown = true;
    reasons.push('SCOPE_UNRESOLVED');
  }
  const state: FactState = conflict ? 'conflict' : unknown ? 'unknown' : stale ? 'stale' : 'known';
  return { state, reasons: [...new Set(reasons)].slice(0, 64) };
}

export type FactEvaluationInput = DeriveInput & {
  readonly factName: string;
  readonly required: boolean;
  readonly now: Instant;
  /** Contract `optionalDefaults` for this fact, keyed by field (optional facts only, DR-038). */
  readonly defaults?: Readonly<Record<string, OptionalDefault>>;
  readonly onSuppressed?: (field: string, reason: string) => void;
};

export type FactEvaluation = {
  readonly state: FactState;
  readonly reasons: readonly string[];
  readonly fields: Record<string, FactFieldValue>;
  readonly appliedDefaults: readonly AppliedDefault[];
};

function toFieldValue(field: DerivedField): FactFieldValue {
  const graphAttributed =
    field.value !== null &&
    field.discoveryMethods.includes('TEAMWORK_GRAPH') &&
    field.sourceRefs.some((r) => r.discoveredVia === 'TEAMWORK_GRAPH');
  return {
    value: field.value,
    valueState: field.valueState,
    reasons: [...field.reasons],
    provenanceClass: field.provenanceClass,
    queryMethods: [...field.queryMethods],
    discoveryMethods: [...field.discoveryMethods],
    verificationStatus: field.verificationStatus,
    graphAttributed,
    sourceRefs: [...field.sourceRefs],
    inclusion: [...field.inclusion],
  };
}

/** Derives, gates and folds one fact (design §5.5 "gate + fold per fact; apply defaults"). */
export function evaluateFact(input: FactEvaluationInput): FactEvaluation {
  const { schema, sources, now } = input;
  const gate = (name: string, field: DerivedField) =>
    gateField(name, field, {
      fieldSources: schema.fieldSources[name] ?? 'SYSTEM',
      sources,
      scopeResolved: input.scope.resolved,
      now,
      ...(input.onSuppressed === undefined ? {} : { onSuppressed: input.onSuppressed }),
    });
  const gated = new Map<string, DerivedField>();
  for (const [name, field] of deriveFields(input)) gated.set(name, gate(name, field));
  for (const rule of input.rules) {
    if (rule.rule === 'COLLECT_IDS')
      gated.set(rule.field, gate(rule.field, collectIds(rule, gated)));
  }
  const folded = foldFact(schema, gated, sources, input.scope.resolved, now);
  const appliedDefaults: AppliedDefault[] = [];
  const reasons = [...folded.reasons];
  if (!input.required) {
    for (const [name, value] of Object.entries(input.defaults ?? {})) {
      const field = gated.get(name);
      const spec = schema.fieldSources[name];
      if (field === undefined || !Array.isArray(spec) || spec[0] === undefined) continue;
      if (field.valueState !== 'NULL_UNKNOWN' && field.valueState !== 'NULL_STALE') continue;
      const reason = `OPTIONAL_DEFAULT_APPLIED:${name}`;
      gated.set(name, {
        ...field,
        value: value.value,
        valueState: 'DEFAULT_APPLIED',
        reasons: [...field.reasons, reason].slice(0, 64),
      });
      appliedDefaults.push({
        fact: input.factName,
        field: name,
        value: value.value,
        rationale: value.rationale,
        sourceKey: spec[0],
        reason: field.reasons[0] ?? reason,
      });
      reasons.push(reason);
    }
  }
  const fields: Record<string, FactFieldValue> = {};
  for (const name of Object.keys(schema.fields)) {
    const field = gated.get(name);
    if (field !== undefined) fields[name] = toFieldValue(field);
  }
  fields[schema.stateField] = {
    value: folded.state,
    valueState: 'SYSTEM',
    reasons: reasons.slice(0, 64),
    provenanceClass: 'DERIVED',
    queryMethods: [],
    discoveryMethods: [],
    verificationStatus: 'NOT_VERIFIABLE',
    graphAttributed: false,
    sourceRefs: [],
    inclusion: [],
  };
  return { state: folded.state, reasons: reasons.slice(0, 64), fields, appliedDefaults };
}

/** Snapshot state: the worst state of the required facts; optional facts never count (DR-105). */
export function snapshotState(
  facts: readonly { readonly required: boolean; readonly state: FactState }[],
): FactState {
  return worstState(facts.filter((f) => f.required).map((f) => f.state));
}
