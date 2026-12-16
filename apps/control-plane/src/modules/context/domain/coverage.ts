import type {
  AdapterResult,
  ContextAdapterKind,
  CoverageState,
  MappingResolutionState,
} from '@procedureos/contracts';

/**
 * The coverage algorithm (S05 design §5.2, S05-DR-095 – -097; CDR-004). Pure: every reason is
 * kept (S05-DR-103), and the coverage is the first match in a fixed precedence. A DISCOVERY
 * adapter, or one that cannot assert completeness, never yields COMPLETE (S05-DR-096).
 */

export type CoverageInput = {
  /** False for a background source without tenant approval: not queried (S05-DR-121). */
  readonly principalApproved: boolean;
  /** The scope as the source sees it; `unmappedForSource` when no template value could bind. */
  readonly scope: { readonly state: MappingResolutionState; readonly unmappedForSource?: boolean };
  readonly adapter: {
    readonly kind: ContextAdapterKind;
    readonly supportsCompletenessAssertion: boolean;
  };
  /** `null` when the source was not queried. */
  readonly result: Pick<
    AdapterResult,
    'outcome' | 'records' | 'completeness' | 'access' | 'unsupportedFields'
  > | null;
  readonly verification: { readonly unverifiable: number; readonly limitExceeded: boolean };
};

export type CoverageOutcome = {
  readonly coverage: CoverageState;
  /** Unsuffixed codes, e.g. `SOURCE_PARTIAL:MAX_RECORDS`; the caller adds `:<sourceKey>`. */
  readonly reasons: readonly string[];
};

const SCOPE_REASON: Readonly<Record<MappingResolutionState, string | null>> = {
  RESOLVED: null,
  AMBIGUOUS: 'SCOPE_AMBIGUOUS',
  UNMAPPED: 'SCOPE_UNMAPPED',
  CANDIDATE_ONLY: 'SCOPE_CANDIDATE_ONLY',
  EXPIRED: 'SCOPE_EXPIRED',
  CONFLICT: 'SCOPE_UNRESOLVED:CONFLICT',
};

const code = (reason: string) => reason.split(':')[0] ?? reason;

export function computeCoverage(input: CoverageInput): CoverageOutcome {
  if (!input.principalApproved) {
    return { coverage: 'UNKNOWN', reasons: ['PRINCIPAL_NOT_APPROVED'] };
  }
  const reasons: string[] = [];
  if (input.scope.unmappedForSource === true) reasons.push('SCOPE_UNMAPPED_FOR_SOURCE');
  else {
    const scopeReason = SCOPE_REASON[input.scope.state];
    if (scopeReason !== null) reasons.push(scopeReason);
  }
  const res = input.result;
  if (res === null) {
    if (reasons.length === 0) reasons.push('SOURCE_UNKNOWN');
  } else {
    if (res.outcome === 'DENIED' || res.access.permissionLimited === 'YES') {
      reasons.push('SOURCE_ACCESS_LIMITED');
    }
    if (res.outcome === 'UNSUPPORTED_SOURCE' || res.unsupportedFields.length > 0) {
      reasons.push('SOURCE_UNSUPPORTED');
    }
    const failed =
      res.outcome === 'UNAVAILABLE' || res.outcome === 'TIMEOUT' || res.outcome === 'ERROR';
    // Records before a failure are a partial result, not an outage (design §5.2 edge case).
    if (failed && res.records.length === 0) reasons.push('SOURCE_UNAVAILABLE');
    const truncation =
      res.completeness.truncationReason ??
      (res.outcome === 'TIMEOUT' && res.records.length > 0 ? 'DEADLINE' : undefined);
    if (
      res.completeness.truncated ||
      res.outcome === 'PARTIAL' ||
      (failed && res.records.length > 0)
    ) {
      reasons.push(truncation === undefined ? 'SOURCE_PARTIAL' : `SOURCE_PARTIAL:${truncation}`);
    }
    if (!res.completeness.paginationConsistent) reasons.push('INCONSISTENT_PAGINATION');
    if (
      res.access.issueSecurity === 'UNVERIFIED' ||
      res.access.permissionLimited === 'UNDETERMINABLE'
    ) {
      reasons.push('ISSUE_SECURITY_UNVERIFIED');
    }
  }
  if (input.verification.unverifiable > 0) reasons.push('CANDIDATE_UNVERIFIABLE');
  if (input.verification.limitExceeded) reasons.push('CANDIDATE_LIMIT');
  if (
    input.adapter.kind === 'DISCOVERY' ||
    !input.adapter.supportsCompletenessAssertion ||
    !res?.completeness.assertedComplete
  ) {
    reasons.push('COMPLETENESS_NOT_ASSERTED');
  }
  if (reasons.length === 0) return { coverage: 'COMPLETE_WITHIN_DECLARED_SCOPE', reasons };
  return { coverage: precedence(reasons), reasons };
}

function precedence(reasons: readonly string[]): CoverageState {
  const codes = new Set(reasons.map(code));
  const has = (c: string) => codes.has(c);
  if (
    [...codes].some((c) => c.startsWith('SCOPE_')) ||
    has('ISSUE_SECURITY_UNVERIFIED') ||
    has('CANDIDATE_UNVERIFIABLE') ||
    has('SOURCE_UNKNOWN') ||
    (codes.size === 1 && has('COMPLETENESS_NOT_ASSERTED'))
  ) {
    return 'UNKNOWN';
  }
  if (has('SOURCE_ACCESS_LIMITED')) return 'ACCESS_LIMITED';
  if (has('SOURCE_UNSUPPORTED')) return 'UNSUPPORTED';
  if (has('SOURCE_UNAVAILABLE')) return 'UNAVAILABLE';
  if (has('SOURCE_PARTIAL') || has('INCONSISTENT_PAGINATION') || has('CANDIDATE_LIMIT')) {
    return 'PARTIAL';
  }
  return 'UNKNOWN';
}

export type DisplayedCoverage = CoverageState | 'INCOMPLETE';

/** Message key of the generic state (S05-DR-097). */
export const INCOMPLETE_GENERIC_KEY = 'pos.context.incompleteGeneric';

/**
 * What a viewer is shown (S05-DR-097). The evaluating user sees ACCESS_LIMITED, UNAVAILABLE,
 * UNSUPPORTED and PARTIAL as they are; an UNKNOWN caused by candidates or issue security is the
 * generic INCOMPLETE, which reveals nothing about records the viewer may not see. Other viewers
 * see INCOMPLETE for anything short of complete until the per-source re-check (§5.8) says more.
 */
export function displayCoverage(
  coverage: CoverageState,
  reasons: readonly string[],
  viewerIsEvaluator: boolean,
): DisplayedCoverage {
  if (coverage === 'COMPLETE_WITHIN_DECLARED_SCOPE') return coverage;
  if (!viewerIsEvaluator) return 'INCOMPLETE';
  const codes = new Set(reasons.map(code));
  if (
    coverage === 'UNKNOWN' &&
    (codes.has('CANDIDATE_UNVERIFIABLE') || codes.has('ISSUE_SECURITY_UNVERIFIED'))
  ) {
    return 'INCOMPLETE';
  }
  return coverage;
}
