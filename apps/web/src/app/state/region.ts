import { isPosError, mapErrorToUiState } from '../bridge/errors.js';
import type { PosError } from '../bridge/errors.js';
import { toPosError } from '../ui/ErrorState.js';

/**
 * The data-region machine of `DataBoundary` (design §5.1.1) as a pure function of the query, so
 * every transition is unit-tested without rendering.
 */

/**
 * `area`: an area or list route, where `FORBIDDEN` is a permission-denied state naming the role.
 * `resource`: one record, where `FORBIDDEN` and `NOT_FOUND` look identical (S17-DR-025).
 */
export type RegionTarget = 'area' | 'resource';

/** The query fields the machine reads (a TanStack `UseQueryResult` has them all). */
export type RegionQuery<T> = {
  readonly status: 'pending' | 'error' | 'success';
  readonly data: T | undefined;
  readonly error: unknown;
  readonly isFetching: boolean;
};

export type RegionRules<T> = {
  readonly target: RegionTarget;
  /** Loaded and nothing to show; only for owners whose coverage does not limit the list. */
  readonly isEmpty?: (data: T) => boolean;
  /** Display names of the sections that failed while the rest loaded (S17-DR-024). */
  readonly missing?: (data: T) => readonly string[];
};

export type Region<T> =
  | { readonly state: 'LOADING'; readonly data?: T }
  | { readonly state: 'READY' | 'EMPTY'; readonly data: T }
  | { readonly state: 'PARTIAL'; readonly data: T; readonly missing: readonly string[] }
  | { readonly state: 'DENIED' | 'NOT_AVAILABLE' | 'ERROR'; readonly error: PosError };

/** Failures that end access: the region stops showing data it already had. */
function accessLost(error: PosError, target: RegionTarget): 'DENIED' | 'NOT_AVAILABLE' | null {
  const view = mapErrorToUiState(error, { operation: 'query', target });
  switch (view.state) {
    case 'PERMISSION_DENIED':
      return 'DENIED';
    case 'NOT_AVAILABLE':
      return 'NOT_AVAILABLE';
    case 'FIELD_ERRORS':
    case 'SESSION_EXPIRED':
    case 'STALE':
    case 'INTENT_CONFLICT':
    case 'BLOCKED':
    case 'EXPLANATION':
    case 'ACCEPTED_PENDING':
    case 'WAITING':
    case 'PARTIAL':
    case 'MANUAL_PATH':
    case 'ERROR':
    case 'OUTCOME_UNKNOWN':
      return null;
  }
}

export function regionOf<T>(query: RegionQuery<T>, rules: RegionRules<T>): Region<T> {
  const { data } = query;
  if (query.status === 'error' || (query.error !== null && query.error !== undefined)) {
    const error = toPosError(query.error);
    const lost = isPosError(query.error) ? accessLost(error, rules.target) : null;
    if (lost !== null) return { state: lost, error };
    // A failed refresh keeps what was shown; a failed first load is an error state.
    if (data === undefined) {
      return query.isFetching ? { state: 'LOADING' } : { state: 'ERROR', error };
    }
  }
  if (data === undefined) return { state: 'LOADING' };
  const missing = rules.missing?.(data) ?? [];
  if (missing.length > 0) return { state: 'PARTIAL', data, missing };
  if (rules.isEmpty?.(data) === true) return { state: 'EMPTY', data };
  return { state: 'READY', data };
}
