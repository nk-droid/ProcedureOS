import { createContext, useContext, useMemo } from 'react';
import type { ReactNode } from 'react';
import type {
  GetMyCapabilitiesParams,
  GetMyCapabilitiesResult,
  PermissionKey,
} from '@procedureos/contracts';
import { usePosQuery } from '../query/usePosQuery.js';

/** Every permission before any resource is named, for navigation (S17-DR-018); no resources. */
export const CAPABILITY_PARAMS: GetMyCapabilitiesParams = { resources: [], includeTenant: true };
/** S17-DR-020: refetched every 5 minutes while the page is visible. */
export const CAPABILITY_REFRESH_MS = 5 * 60_000;

export type CapabilitiesState =
  | { readonly status: 'loading' }
  | {
      readonly status: 'ready';
      readonly caps: GetMyCapabilitiesResult;
      readonly refresh: () => void;
    }
  /** E-02: the query failed; navigation falls back to the limited set. */
  | { readonly status: 'unavailable'; readonly refresh: () => void };

const CapabilitiesContext = createContext<CapabilitiesState>({ status: 'loading' });

/**
 * Loads the caller's capabilities at bootstrap and keeps them fresh: every 5 minutes while visible
 * and after `FORBIDDEN`, `SOD_VIOLATION` or `DELEGATION_INVALID` (the data layer invalidates
 * them, S17-DR-020). UI affordances only; the server re-evaluates every operation.
 */
export function CapabilitiesProvider({ children }: { children: ReactNode }): React.JSX.Element {
  const query = usePosQuery('getMyCapabilities', CAPABILITY_PARAMS, {
    staleTime: CAPABILITY_REFRESH_MS,
    refetchInterval: CAPABILITY_REFRESH_MS,
    refetchIntervalInBackground: false,
  });
  const { data, isError, isFetching, refetch } = query;
  const value = useMemo<CapabilitiesState>(() => {
    const refresh = (): void => {
      void refetch();
    };
    if (data !== undefined) return { status: 'ready', caps: data.result, refresh };
    if (isError && !isFetching) return { status: 'unavailable', refresh };
    return { status: 'loading' };
  }, [data, isError, isFetching, refetch]);
  return <CapabilitiesContext.Provider value={value}>{children}</CapabilitiesContext.Provider>;
}

export function useCapabilities(): CapabilitiesState {
  return useContext(CapabilitiesContext);
}

/**
 * Whether a permission is currently `ALLOWED` on every resource; `undefined` while unknown.
 * `CONDITIONAL` is `false` here: only the resource can tell. For affordances only: action buttons
 * prefer server `permitted` flags or the resource's capabilities (S17-DR-021).
 */
export function useCan(key: PermissionKey): boolean | undefined {
  const state = useCapabilities();
  return state.status === 'ready' ? state.caps.tenant[key] === 'ALLOWED' : undefined;
}
