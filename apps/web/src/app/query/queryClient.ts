import { QueryClient } from '@tanstack/react-query';
import type { QueryKey } from '@tanstack/react-query';
import { queryRetryDelay, shouldRetryQuery } from '../bridge/errors.js';

/** S17-DR-010 cache defaults. */
export const LIST_STALE_TIME_MS = 30_000;
export const DETAIL_STALE_TIME_MS = 10_000;
export const GC_TIME_MS = 5 * 60_000;

/** Lists (`list*` queries) stay fresh for 30 s, everything else (detail views) for 10 s. */
export function staleTimeFor(queryKey: QueryKey): number {
  const name = queryKey[0];
  return typeof name === 'string' && name.startsWith('list')
    ? LIST_STALE_TIME_MS
    : DETAIL_STALE_TIME_MS;
}

/**
 * The app's query cache. Queries refetch on window focus and retry per S17-DR-008; commands are
 * never retried here (the bridge client owns the single same-key retry, S17-DR-004).
 */
export function createPosQueryClient(): QueryClient {
  return new QueryClient({
    defaultOptions: {
      queries: {
        staleTime: (query) => staleTimeFor(query.queryKey),
        gcTime: GC_TIME_MS,
        refetchOnWindowFocus: true,
        refetchIntervalInBackground: false,
        // Fail fast into the error state instead of pausing while the browser reports offline.
        networkMode: 'always',
        retry: shouldRetryQuery,
        retryDelay: (attempt, error) => queryRetryDelay(attempt, error),
      },
      mutations: { retry: false, networkMode: 'always' },
    },
  });
}
