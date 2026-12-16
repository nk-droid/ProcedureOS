import type { CoverageState, FieldSourceSpec, Instant } from '@procedureos/contracts';
import type { DerivedField, SourceEvidence } from './deriver/types.js';

/**
 * Fact gating (S05 design §5.3, S05-DR-100, -104; CDR-005, INV-05). A `true` stands only on a
 * verified authoritative record whose applicability is established. A "clear" value — `false`,
 * an empty list, any non-`true` value of a source-backed field — stands only when every source
 * of the field is complete within its declared scope, fresh, scope-resolved and free of
 * unresolved records and unverifiable candidates. Otherwise the field is `null` and every reason
 * is kept (S05-DR-103); each suppression is reported to `onSuppressed` for the
 * `pos_context_negative_fact_suppressed_total{field, reason}` metric.
 */

export type GateContext = {
  readonly fieldSources: FieldSourceSpec;
  readonly sources: Readonly<Record<string, SourceEvidence>>;
  readonly scopeResolved: boolean;
  readonly now: Instant;
  readonly onSuppressed?: (field: string, reason: string) => void;
};

const COVERAGE_REASON: Readonly<Record<CoverageState, string>> = {
  COMPLETE_WITHIN_DECLARED_SCOPE: '',
  PARTIAL: 'SOURCE_PARTIAL',
  UNAVAILABLE: 'SOURCE_UNAVAILABLE',
  ACCESS_LIMITED: 'SOURCE_ACCESS_LIMITED',
  UNSUPPORTED: 'SOURCE_UNSUPPORTED',
  UNKNOWN: 'SOURCE_UNKNOWN',
};

/** Fresh strictly before `freshUntil` (half-open); no bound is never fresh. */
export function isFresh(freshUntil: Instant | null, now: Instant): boolean {
  return freshUntil !== null && Date.parse(now) < Date.parse(freshUntil);
}

export function gateField(field: string, derived: DerivedField, ctx: GateContext): DerivedField {
  const srcs = ctx.fieldSources;
  if (srcs === 'SCOPE' || srcs === 'SYSTEM' || derived.value === null) return derived;
  if (derived.value === true) {
    const supported = derived.supporting.some(
      (r) => r.verified && r.provenance === 'AUTHORITATIVE_SOURCE',
    );
    return supported
      ? derived
      : nulled(derived, 'NULL_UNKNOWN', ['POSITIVE_UNSUPPORTED'], field, ctx, false);
  }
  const suppressed: string[] = [];
  const stale: string[] = [];
  for (const s of srcs) {
    const evidence = ctx.sources[s];
    if (evidence === undefined) {
      suppressed.push(`NEGATIVE_SUPPRESSED:SOURCE_UNKNOWN:${s}`);
      continue;
    }
    if (evidence.coverage !== 'COMPLETE_WITHIN_DECLARED_SCOPE') {
      suppressed.push(`NEGATIVE_SUPPRESSED:${COVERAGE_REASON[evidence.coverage]}:${s}`);
    }
    if (!isFresh(evidence.freshUntil, ctx.now)) stale.push(`FRESHNESS_EXCEEDED:${s}`);
    if (evidence.unverifiableCandidates > 0 || (derived.unresolvedBySource[s] ?? 0) > 0) {
      suppressed.push(`NEGATIVE_SUPPRESSED:CANDIDATE_APPLICABILITY_UNRESOLVED:${s}`);
    }
  }
  if (!ctx.scopeResolved) suppressed.push('NEGATIVE_SUPPRESSED:SCOPE_UNRESOLVED');
  if (suppressed.length > 0) {
    return nulled(derived, 'NULL_UNKNOWN', [...suppressed, ...stale], field, ctx, true);
  }
  if (stale.length > 0) return nulled(derived, 'NULL_STALE', stale, field, ctx, true);
  return derived;
}

function nulled(
  derived: DerivedField,
  valueState: 'NULL_UNKNOWN' | 'NULL_STALE',
  reasons: readonly string[],
  field: string,
  ctx: GateContext,
  negative: boolean,
): DerivedField {
  if (negative) {
    for (const reason of reasons) ctx.onSuppressed?.(field, reason);
  }
  return {
    ...derived,
    value: null,
    valueState,
    reasons: [...new Set([...derived.reasons, ...reasons])].slice(0, 64),
  };
}
