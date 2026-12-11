import { useQuery } from '@tanstack/react-query';
import type { UseQueryOptions, UseQueryResult } from '@tanstack/react-query';
import type { Ok, PageRequest } from '@procedureos/contracts';
import { usePosClient } from '../bridge/PosClientProvider.js';
import type { QueryName, QueryParams, QueryResult } from '../bridge/operations.js';
import { posKeys } from './keys.js';
import type { PosQueryKey } from './keys.js';

/** Cache entries hold the whole `Ok` envelope so screens can show its correlation ID. */
export type PosQueryData<Q extends QueryName> = Ok<QueryResult<Q>>;

export type PosQueryOptions<Q extends QueryName> = Omit<
  UseQueryOptions<PosQueryData<Q>, Error, PosQueryData<Q>, PosQueryKey<Q>>,
  'queryKey' | 'queryFn'
> & { readonly page?: PageRequest };

/** Reads one owner query through the bridge client with the app's cache policy (S17-DR-010). */
export function usePosQuery<Q extends QueryName>(
  name: Q,
  params: QueryParams<Q>,
  options: PosQueryOptions<Q> = {},
): UseQueryResult<PosQueryData<Q>> {
  const client = usePosClient();
  const { page, ...queryOptions } = options;
  return useQuery({
    ...queryOptions,
    queryKey: posKeys.query(name, params, page),
    queryFn: ({ signal }) => client.query(name, params, page, { signal }),
  });
}
