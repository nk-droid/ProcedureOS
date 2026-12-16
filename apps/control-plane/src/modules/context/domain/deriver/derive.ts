import type {
  DimensionResolution,
  FactSchemaV1,
  InclusionResult,
  JsonValue,
  QueryMethod,
  ScopeResolution,
  SourceRef,
} from '@procedureos/contracts';
import type { ApplicabilitySpec, DeclarativeFieldRule } from '@procedureos/extension-sdk';
import { evaluatePredicate } from './predicate.js';
import type { Tri } from './predicate.js';
import type { DerivationRecord, DerivedField, SourceEvidence } from './types.js';

/**
 * The declarative deriver (S05 design §5.4, S05-DR-064). Pure and generic: profile rules decide
 * each fact field from the sources' records, the resolved scope and the snapshot ID. Values here
 * are not yet gated: `gateField` (§5.3) decides whether a `true` or a "clear" value may stand.
 */

export const DERIVER_ENGINE_VERSION = 'declarative@1.0.0';

/** Whether a canonical ID belongs to a family (CANONICAL_IN_FAMILY); `null` when not known. */
export type FamilyLookup = (dimension: string, member: string, family: string) => boolean | null;

export type DeriveInput = {
  readonly schema: FactSchemaV1;
  readonly rules: readonly DeclarativeFieldRule[];
  readonly sources: Readonly<Record<string, SourceEvidence>>;
  readonly scope: ScopeResolution;
  /** The qualification scope version, when the scope has one. */
  readonly scopeVersion: string | null;
  readonly snapshotId: string;
  readonly inFamily?: FamilyLookup;
};

type DimensionOutcome = {
  readonly state: 'MATCH' | 'MISMATCH' | 'UNRESOLVED';
  readonly reason?: string;
  readonly ambiguous: boolean;
};

const MAX_REFS = 1000;

function dimensionOutcome(
  spec: ApplicabilitySpec['dimensions'][number],
  record: DerivationRecord,
  scope: ReadonlyMap<string, DimensionResolution>,
  inFamily: FamilyLookup | undefined,
): DimensionOutcome {
  const dim = spec.dimension;
  const value = Object.hasOwn(record.scopeValues, spec.recordScopeField)
    ? record.scopeValues[spec.recordScopeField]
    : undefined;
  if (value === undefined || (value.external === null && value.canonical === null)) {
    return spec.whenRecordValueMissing === 'NOT_CONSTRAINED'
      ? { state: 'MATCH', ambiguous: false }
      : { state: 'UNRESOLVED', reason: `SCOPE_VALUE_MISSING:${dim}`, ambiguous: false };
  }
  if (value.state === 'AMBIGUOUS' || value.state === 'CONFLICT') {
    return {
      state: 'UNRESOLVED',
      reason: `SCOPE_DIMENSION_${value.state}:${dim}`,
      ambiguous: true,
    };
  }
  if (value.state !== 'RESOLVED' || value.canonical === null) {
    return {
      state: 'UNRESOLVED',
      reason: `SCOPE_DIMENSION_${value.state}:${dim}`,
      ambiguous: false,
    };
  }
  const target = scope.get(dim);
  if (target?.state !== 'RESOLVED' || target.canonicalId === null) {
    return { state: 'UNRESOLVED', reason: `SCOPE_UNRESOLVED:${dim}`, ambiguous: false };
  }
  if (value.canonical === target.canonicalId) return { state: 'MATCH', ambiguous: false };
  if (spec.match === 'CANONICAL_EQUALS') {
    return { state: 'MISMATCH', reason: `SCOPE_DIMENSION_MISMATCH:${dim}`, ambiguous: false };
  }
  const member = inFamily?.(dim, value.canonical, target.canonicalId) ?? null;
  if (member === true) return { state: 'MATCH', ambiguous: false };
  if (member === false) {
    return { state: 'MISMATCH', reason: `SCOPE_DIMENSION_MISMATCH:${dim}`, ambiguous: false };
  }
  return { state: 'UNRESOLVED', reason: `SCOPE_FAMILY_UNKNOWN:${dim}`, ambiguous: false };
}

/** Applicability of one record: any MISMATCH excludes it, all MATCH includes it. */
export function applicabilityOf(
  spec: ApplicabilitySpec,
  record: DerivationRecord,
  scope: ScopeResolution,
  inFamily?: FamilyLookup,
): { outcome: InclusionResult['outcome']; reasons: string[]; ambiguous: boolean } {
  const byDim = new Map(scope.dimensions.map((d) => [d.dimension, d]));
  const outcomes = spec.dimensions.map((d) => dimensionOutcome(d, record, byDim, inFamily));
  const reasons = outcomes.flatMap((o) => (o.reason === undefined ? [] : [o.reason]));
  if (outcomes.some((o) => o.state === 'MISMATCH')) {
    return {
      outcome: 'NOT_APPLICABLE',
      reasons: reasons.filter((r) => r.startsWith('SCOPE_DIMENSION_MISMATCH')),
      ambiguous: false,
    };
  }
  if (outcomes.every((o) => o.state === 'MATCH')) {
    return { outcome: 'APPLICABLE', reasons: [], ambiguous: false };
  }
  return { outcome: 'UNRESOLVED', reasons, ambiguous: outcomes.some((o) => o.ambiguous) };
}

function sourceRefOf(record: DerivationRecord, source: SourceEvidence): SourceRef {
  const mappingIds = [
    ...new Set(Object.values(record.scopeValues).flatMap((v) => v.mappingIds ?? [])),
  ].sort();
  return {
    system: source.system,
    objectKey: record.objectKey,
    version: record.version,
    retrievedAt: source.checkedAt,
    accessContext: source.accessContext,
    queryMethod: record.queryMethod,
    ...(record.discoveredVia === undefined ? {} : { discoveredVia: record.discoveredVia }),
    mappingIds: mappingIds.slice(0, 100),
    sourceKey: source.sourceKey,
  };
}

/** A source consulted with nothing to cite (design §3.13 `objectKey: 'none'`). */
function noneRef(source: SourceEvidence, reason: string): SourceRef {
  return {
    system: source.system,
    objectKey: 'none',
    version: null,
    retrievedAt: source.checkedAt,
    accessContext: source.accessContext,
    queryMethod: 'DIRECT_SOURCE_API',
    mappingIds: [],
    sourceKey: source.sourceKey,
    reason,
  };
}

const methodsOf = (records: readonly DerivationRecord[]) => ({
  queryMethods: [...new Set(records.map((r) => r.queryMethod))].sort(),
  discoveryMethods: records.some((r) => r.discoveredVia === 'TEAMWORK_GRAPH')
    ? (['TEAMWORK_GRAPH'] as QueryMethod[])
    : [],
});

const systemField = (value: JsonValue | null, reasons: string[] = []): DerivedField => ({
  value,
  valueState: value === null ? 'NULL_UNKNOWN' : 'SYSTEM',
  reasons,
  provenanceClass: 'DERIVED',
  verificationStatus: 'NOT_VERIFIABLE',
  queryMethods: [],
  discoveryMethods: [],
  sourceRefs: [],
  inclusion: [],
  supporting: [],
  unresolvedBySource: {},
});

const SCOPE_STATE_REASON: Readonly<Record<string, string>> = {
  AMBIGUOUS: 'SCOPE_AMBIGUOUS',
  UNMAPPED: 'SCOPE_UNMAPPED',
  CANDIDATE_ONLY: 'SCOPE_CANDIDATE_ONLY',
  EXPIRED: 'SCOPE_EXPIRED',
};

/** `SCOPE_<state>:<dimension>` for every dimension that did not resolve. */
export function scopeReasons(scope: ScopeResolution): string[] {
  return scope.dimensions
    .filter((d) => d.state !== 'RESOLVED')
    .map((d) => {
      const reason = SCOPE_STATE_REASON[d.state];
      return reason === undefined
        ? `SCOPE_UNRESOLVED:${d.dimension}:${d.state}`
        : `${reason}:${d.dimension}`;
    });
}

function existsApplicable(
  rule: Extract<DeclarativeFieldRule, { rule: 'EXISTS_APPLICABLE' }>,
  input: DeriveInput,
): DerivedField {
  const source = input.sources[rule.source];
  const records = source?.records ?? [];
  const inclusion: InclusionResult[] = [];
  const supporting: DerivationRecord[] = [];
  const unresolved: DerivationRecord[] = [];
  let ambiguous = false;
  for (const record of records) {
    const filter: Tri = evaluatePredicate(rule.recordFilter, record.fields);
    const app = applicabilityOf(rule.applicability, record, input.scope, input.inFamily);
    inclusion.push({
      objectKey: record.objectKey,
      outcome: app.outcome,
      filter,
      reasons: app.reasons.slice(0, 32),
    });
    if (filter === 'TRUE' && app.outcome === 'APPLICABLE') supporting.push(record);
    else if (filter === 'FALSE' || app.outcome === 'NOT_APPLICABLE') continue;
    else {
      unresolved.push(record);
      if (app.ambiguous) ambiguous = true;
    }
  }
  const value = supporting.length > 0 ? true : unresolved.length > 0 ? null : false;
  // An ambiguous scope on a record that could decide the field is a conflict (S05-DR-101).
  const conflict = value === null && ambiguous;
  const cited = value === true ? supporting : value === null ? unresolved : records;
  const sourceRefs =
    source === undefined
      ? []
      : cited.length === 0
        ? [noneRef(source, 'NO_RECORDS')]
        : cited.slice(0, MAX_REFS).map((r) => sourceRefOf(r, source));
  const reasons = conflict
    ? [`FIELD_CONFLICT:${rule.source}`]
    : value === null
      ? [`CANDIDATE_APPLICABILITY_UNRESOLVED:${rule.source}`]
      : [];
  // A filter left UNKNOWN by a value that did not map (design §5.4).
  if (
    value === null &&
    inclusion.some((i) => i.filter === 'UNKNOWN' && i.outcome !== 'NOT_APPLICABLE')
  ) {
    reasons.push(`DOMAIN_VALUE_UNMAPPED:${rule.source}`);
  }
  return {
    value,
    valueState: value !== null ? 'VALUE' : conflict ? 'NULL_CONFLICT' : 'NULL_UNKNOWN',
    reasons,
    provenanceClass: 'AUTHORITATIVE_SOURCE',
    verificationStatus:
      value === true || records.every((r) => r.verified)
        ? 'VERIFIED_BY_AUTHORITATIVE_SOURCE'
        : 'DISCOVERED_UNVERIFIED',
    ...methodsOf(value === true ? supporting : records),
    sourceRefs,
    inclusion: inclusion.slice(0, MAX_REFS),
    supporting,
    unresolvedBySource: { [rule.source]: unresolved.length },
  };
}

/**
 * Derives every field of one fact except `state` and the COLLECT_IDS fields, which depend on
 * gated values (see `collectIds`). Fields without a rule are left out; the profile lint makes
 * every non-state field ruled (T05-006).
 */
export function deriveFields(input: DeriveInput): Map<string, DerivedField> {
  const out = new Map<string, DerivedField>();
  for (const rule of input.rules) {
    switch (rule.rule) {
      case 'EXISTS_APPLICABLE':
        out.set(rule.field, existsApplicable(rule, input));
        break;
      case 'SCOPE_RESOLVED':
        out.set(rule.field, {
          ...systemField(input.scope.resolved, scopeReasons(input.scope)),
          valueState: 'VALUE',
        });
        break;
      case 'SNAPSHOT_ID':
        out.set(rule.field, systemField(input.snapshotId));
        break;
      case 'SCOPE_VERSION':
        out.set(
          rule.field,
          input.scope.resolved && input.scopeVersion !== null
            ? { ...systemField(input.scopeVersion), valueState: 'VALUE' }
            : systemField(null, ['SCOPE_UNRESOLVED']),
        );
        break;
      case 'COLLECT_IDS':
        break;
    }
  }
  return out;
}

/**
 * COLLECT_IDS over gated fields: the keys of the applicable matches behind the named fields. A
 * list is only as known as the fields it lists: if any is null, the list is null, never an empty
 * "no findings" list (CDR-005).
 */
export function collectIds(
  rule: Extract<DeclarativeFieldRule, { rule: 'COLLECT_IDS' }>,
  gated: ReadonlyMap<string, DerivedField>,
): DerivedField {
  const fields = rule.fields.map((f) => gated.get(f));
  const unknown = fields.filter((f) => f === undefined || f.value === null);
  if (unknown.length > 0) {
    const reasons = [...new Set(unknown.flatMap((f) => f?.reasons ?? ['SOURCE_UNKNOWN']))];
    return {
      ...systemField(null, reasons.slice(0, 64)),
      provenanceClass: 'AUTHORITATIVE_SOURCE',
    };
  }
  const sources = new Set(rule.sources);
  const supporting = fields
    .flatMap((f) => f?.supporting ?? [])
    .filter((r, i, all) => all.findIndex((o) => o.objectKey === r.objectKey) === i);
  const refs = fields
    .flatMap((f) => f?.sourceRefs ?? [])
    .filter((ref) => sources.has(ref.sourceKey) && ref.objectKey !== 'none');
  const unique = refs.filter(
    (ref, i) => refs.findIndex((o) => o.objectKey === ref.objectKey) === i,
  );
  const unresolvedBySource: Record<string, number> = {};
  for (const f of fields) {
    for (const [s, n] of Object.entries(f?.unresolvedBySource ?? {})) {
      if (sources.has(s)) unresolvedBySource[s] = (unresolvedBySource[s] ?? 0) + n;
    }
  }
  return {
    value: [...new Set(supporting.map((r) => r.objectKey as string))].sort(),
    valueState: 'VALUE',
    reasons: [],
    provenanceClass: 'AUTHORITATIVE_SOURCE',
    verificationStatus: 'VERIFIED_BY_AUTHORITATIVE_SOURCE',
    ...methodsOf(supporting),
    sourceRefs: unique.slice(0, MAX_REFS),
    inclusion: [],
    supporting,
    unresolvedBySource,
  };
}
