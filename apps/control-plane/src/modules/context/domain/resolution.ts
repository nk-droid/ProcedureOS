import { CANONICAL_ID_PATTERN, isEstablishingMethod } from '@procedureos/contracts';
import type {
  ExternalValuesResult,
  Instant,
  MappingConflictStatus,
  MappingMethod,
  MappingResolutionState,
  MappingSuggester,
  SmpId,
  SubjectResolutionResult,
} from '@procedureos/contracts';

/**
 * Identity resolution (IF-17; S05-DR-051 – -057), pure. Only stable IDs and reviewed mappings
 * establish identity; candidates are reported apart and never establish anything. Intervals are
 * half-open: a mapping valid `[from, until)` no longer applies at `until`. The caller supplies the
 * evaluation time (D-22) and the rows of one external value and kind (or one canonical subject).
 */

/** The parts of a mapping row resolution reads. */
export type ResolutionRow = {
  readonly id: SmpId;
  readonly version: number;
  readonly canonicalId: string;
  readonly externalValueNorm: string;
  readonly mappingMethod: MappingMethod;
  readonly suggestedBy: MappingSuggester | null;
  readonly validFrom: Instant;
  readonly validUntil: Instant | null;
  readonly conflictStatus: MappingConflictStatus;
};

const time = (instant: Instant) => Date.parse(instant);

/** Whether `[validFrom, validUntil)` contains `at` (S05-DR-057). */
export function validAt(
  row: Pick<ResolutionRow, 'validFrom' | 'validUntil'>,
  at: Instant,
): boolean {
  const t = time(at);
  return time(row.validFrom) <= t && (row.validUntil === null || t < time(row.validUntil));
}

const expiredAt = (row: ResolutionRow, at: Instant) =>
  row.validUntil !== null && time(row.validUntil) <= time(at);

const byId = (a: ResolutionRow, b: ResolutionRow) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0);
const sortedDistinct = (values: Iterable<string>) => [...new Set(values)].sort();

export type ResolveOptions = {
  /**
   * The value comes from a binding's declared stable-ID field: it is itself the canonical ID
   * (S05-DR-052), alongside any mapping rows of the value.
   */
  readonly stableIdValue?: string;
};

/**
 * The resolution state of one external value at `at` (S05-DR-056): more than one canonical ID →
 * `AMBIGUOUS`; one that a flagged conflict touches → `CONFLICT`; one → `RESOLVED`; none, with
 * candidates → `CANDIDATE_ONLY`; none, with establishing mappings that ended → `EXPIRED`; else
 * `UNMAPPED`. Every establishing mapping consulted is returned with its version.
 */
export function resolveRows(
  rows: readonly ResolutionRow[],
  at: Instant,
  options: ResolveOptions = {},
): SubjectResolutionResult {
  const establishing = rows.filter((r) => isEstablishingMethod(r.mappingMethod)).sort(byId);
  const valid = establishing.filter((r) => validAt(r, at));
  const candidates = rows
    .filter((r) => !isEstablishingMethod(r.mappingMethod) && validAt(r, at))
    .sort(byId);
  const stable =
    options.stableIdValue !== undefined && CANONICAL_ID_PATTERN.test(options.stableIdValue)
      ? [options.stableIdValue]
      : [];
  const canonicalIds = sortedDistinct([...stable, ...valid.map((r) => r.canonicalId)]);

  let state: MappingResolutionState;
  if (canonicalIds.length > 1) state = 'AMBIGUOUS';
  else if (canonicalIds.length === 1) {
    state = valid.some((r) => r.conflictStatus === 'CONFLICT_DETECTED') ? 'CONFLICT' : 'RESOLVED';
  } else if (candidates.length > 0) state = 'CANDIDATE_ONLY';
  else if (establishing.some((r) => expiredAt(r, at))) state = 'EXPIRED';
  else state = 'UNMAPPED';

  return {
    state,
    canonicalIds,
    mappings: establishing.map((r) => ({
      id: r.id,
      version: r.version,
      method: r.mappingMethod,
      validFrom: r.validFrom,
      ...(r.validUntil === null ? {} : { validUntil: r.validUntil }),
    })),
    candidates: candidates.map((r) => ({
      id: r.id,
      canonicalId: r.canonicalId,
      suggestedBy: r.suggestedBy,
    })),
  };
}

/**
 * The external values that stand for one canonical subject at `at`: those of establishing
 * mappings in force, and the canonical ID itself for a stable-ID binding. `RESOLVED` when there
 * is any, `EXPIRED` when only ended mappings exist, else `UNMAPPED`.
 */
export function externalValuesOf(
  rows: readonly ResolutionRow[],
  at: Instant,
  options: { readonly stableId?: string } = {},
): ExternalValuesResult {
  const establishing = rows.filter((r) => isEstablishingMethod(r.mappingMethod)).sort(byId);
  const valid = establishing.filter((r) => validAt(r, at));
  const values = sortedDistinct([
    ...(options.stableId === undefined ? [] : [options.stableId]),
    ...valid.map((r) => r.externalValueNorm),
  ]);
  const state: MappingResolutionState =
    values.length > 0
      ? 'RESOLVED'
      : establishing.some((r) => expiredAt(r, at))
        ? 'EXPIRED'
        : 'UNMAPPED';
  return { values, mappingIds: valid.map((r) => r.id), state };
}
