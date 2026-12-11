import type { PageRequest } from '@procedureos/contracts';
import type { QueryName, QueryParams } from '../bridge/operations.js';

/**
 * Query keys are `[name, params]` (plus the page when paginated), so invalidating `[name]`
 * reaches every cached variant of one owner query (S17-DR-010).
 */
export type PosQueryKey<Q extends QueryName = QueryName> =
  readonly [Q, QueryParams<Q>] | readonly [Q, QueryParams<Q>, PageRequest];

export const posKeys = {
  /** Prefix matching every cached variant of `name`. */
  all<Q extends string>(name: Q): readonly [Q] {
    return [name];
  },
  query<Q extends QueryName>(name: Q, params: QueryParams<Q>, page?: PageRequest): PosQueryKey<Q> {
    return page === undefined ? [name, params] : [name, params, page];
  },
};
