import { useEffect, useState } from 'react';
import type { ReactNode } from 'react';
import {
  LoadingState,
  NotAvailableState,
  PartialDataBanner,
  PermissionDeniedState,
} from '@procedureos/ui-kit';
import type { StateHeadingLevel } from '@procedureos/ui-kit';
import { QueryErrorState, useRequiredRoleName } from '../ui/ErrorState.js';
import { regionOf } from './region.js';
import type { Region, RegionQuery, RegionRules } from './region.js';

/** S17-DR-023: a skeleton only when loading takes longer than this. */
export const SKELETON_DELAY_MS = 150;

/** `true` once `active` has held for `delayMs`; `false` again as soon as it ends. */
export function useDelayedFlag(active: boolean, delayMs: number): boolean {
  const [shown, setShown] = useState(false);
  useEffect(() => {
    if (!active) return undefined;
    const timer = setTimeout(() => {
      setShown(true);
    }, delayMs);
    return () => {
      clearTimeout(timer);
      setShown(false);
    };
  }, [active, delayMs]);
  return active && shown;
}

export type DataBoundaryProps<T> = RegionRules<T> & {
  /** A TanStack query result (or anything with the same fields). */
  query: RegionQuery<T> & { refetch?: () => unknown };
  /** Rendered with the data when it loaded (`READY`, `PARTIAL`, and `EMPTY` without `empty`). */
  children: (data: T, region: Region<T>) => ReactNode;
  /** The `EMPTY` state, usually an `EmptyState` with the permitted primary action. */
  empty?: ReactNode;
  /** Assistive-technology text while loading. */
  loadingLabel?: ReactNode;
  /** The role to name when a refusal names no template role (area targets). */
  requiredRole?: string;
  headingLevel?: StateHeadingLevel;
};

/**
 * Every data-bound region renders through `DataBoundary` (S17-DR-022): loading (a skeleton after
 * 150 ms, `aria-busy` while loading or refreshing), empty, partial, permission-denied,
 * not-available and error states come from the region machine (design §5.1.1). A refresh keeps
 * the shown data. A resource refused or missing renders the same not-available copy (INV-11).
 */
export function DataBoundary<T>({
  query,
  children,
  empty,
  loadingLabel,
  requiredRole,
  headingLevel,
  ...rules
}: DataBoundaryProps<T>): React.JSX.Element {
  const region = regionOf(query, rules);
  const skeleton = useDelayedFlag(region.state === 'LOADING', SKELETON_DELAY_MS);
  const roleName = useRequiredRoleName();
  const busy = region.state === 'LOADING' || query.isFetching;
  const retry =
    query.refetch === undefined
      ? undefined
      : () => {
          void query.refetch?.();
        };

  let body: ReactNode;
  switch (region.state) {
    case 'LOADING':
      body = skeleton ? (
        <LoadingState {...(loadingLabel === undefined ? {} : { label: loadingLabel })} />
      ) : null;
      break;
    case 'READY':
      body = children(region.data, region);
      break;
    case 'EMPTY':
      body = empty ?? children(region.data, region);
      break;
    case 'PARTIAL':
      body = (
        <>
          <PartialDataBanner
            missing={region.missing}
            {...(headingLevel === undefined ? {} : { headingLevel })}
          />
          {children(region.data, region)}
        </>
      );
      break;
    case 'DENIED': {
      const role = roleName(region.error) ?? requiredRole;
      body = (
        <PermissionDeniedState
          {...(role === undefined ? {} : { requiredRole: role })}
          {...(headingLevel === undefined ? {} : { headingLevel })}
        />
      );
      break;
    }
    case 'NOT_AVAILABLE':
      body = <NotAvailableState {...(headingLevel === undefined ? {} : { headingLevel })} />;
      break;
    case 'ERROR':
      body = (
        <QueryErrorState
          error={region.error}
          context={{ operation: 'query', target: rules.target }}
          retrying={query.isFetching}
          {...(retry === undefined ? {} : { onRetry: retry })}
          {...(headingLevel === undefined ? {} : { headingLevel })}
        />
      );
      break;
  }
  return (
    <div aria-busy={busy} data-pos-region={region.state} data-testid="pos-data-boundary">
      {body}
    </div>
  );
}
