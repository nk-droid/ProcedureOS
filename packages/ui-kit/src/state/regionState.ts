/**
 * Data-region states from the `DataBoundary` machine (design §5.1.1). ui-kit components take the
 * state of the region that feeds them so they never render "none" or a success tone for data
 * that did not load (S17-DR-024, S17-DR-027).
 */
export type RegionState =
  'LOADING' | 'READY' | 'EMPTY' | 'PARTIAL' | 'DENIED' | 'NOT_AVAILABLE' | 'STALE' | 'ERROR';

/** Loaded successfully: `READY`, or `EMPTY` (loaded, nothing to show). */
export function isRegionSettled(state: RegionState): boolean {
  return state === 'READY' || state === 'EMPTY';
}
