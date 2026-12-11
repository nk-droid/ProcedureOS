import type { GatewayCall } from '../call.js';
import { isBuilderCql } from '../cql/builder.js';
import type { Cql } from '../cql/builder.js';
import { GatewayError } from '../errors/gateway-error.js';
import { CONFLUENCE_PATHS, CONFLUENCE_QUERY } from './endpoints.js';
import type { ConfluenceCore } from './pages.js';
import { collectPages, listLimits } from './paging.js';
import { contentSearchSchema } from './schemas.js';
import type { ConfluenceList, ConfluenceListOptions, ConfluencePageSummary } from './types.js';

export type ConfluenceSearchQuery = ConfluenceListOptions & {
  /** From `buildCql({ type: 'page', ... })`; raw strings do not type-check. */
  readonly cql: Cql;
};

/** Longest query sent; builder output stays far below it. */
export const MAX_CQL_LENGTH = 4_000;

/**
 * `searchPages`: CQL search for pages, returning identifying metadata only (no body, no excerpt).
 * Only builder output type-checks; at runtime a string `buildCql` could not have written (a cast
 * or concatenated string, even one starting with the page clause) is `VALIDATION_FAILED`, and any
 * non-page hit is dropped.
 */
export async function searchPages(
  core: ConfluenceCore,
  call: GatewayCall,
  query: ConfluenceSearchQuery,
): Promise<ConfluenceList<ConfluencePageSummary>> {
  const cql: unknown = query.cql;
  if (typeof cql !== 'string' || cql.length > MAX_CQL_LENGTH || !isBuilderCql(cql)) {
    throw new GatewayError('VALIDATION_FAILED');
  }
  const limits = listLimits(query);
  return collectPages(limits, (cursor, limit) =>
    core.execute(call, {
      product: 'CONFLUENCE',
      method: 'GET',
      path: CONFLUENCE_PATHS.contentSearch(),
      query: {
        [CONFLUENCE_QUERY.cql]: cql,
        [CONFLUENCE_QUERY.limit]: String(limit),
        [CONFLUENCE_QUERY.expand]: CONFLUENCE_QUERY.searchExpand,
        ...(cursor === undefined ? {} : { [CONFLUENCE_QUERY.cursor]: cursor }),
      },
      operation: 'confluence.searchPages',
      kind: 'READ',
      access: 'METADATA',
      schema: contentSearchSchema,
    }),
  );
}
