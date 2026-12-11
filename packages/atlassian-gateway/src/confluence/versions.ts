import type { GatewayCall } from '../call.js';
import { CONFLUENCE_PATHS, CONFLUENCE_QUERY } from './endpoints.js';
import { confluenceIdParam } from './ids.js';
import type { ConfluenceCore } from './pages.js';
import { collectPages, listLimits } from './paging.js';
import { pageVersionsSchema } from './schemas.js';
import type { ConfluenceList, ConfluenceListOptions, ConfluenceVersion } from './types.js';

/** `listPageVersions`: published versions, newest first, metadata only. */
export async function listPageVersions(
  core: ConfluenceCore,
  call: GatewayCall,
  pageId: string,
  options: ConfluenceListOptions = {},
): Promise<ConfluenceList<ConfluenceVersion>> {
  const id = confluenceIdParam(pageId);
  const limits = listLimits(options);
  return collectPages(limits, (cursor, limit) =>
    core.execute(call, {
      product: 'CONFLUENCE',
      method: 'GET',
      path: CONFLUENCE_PATHS.pageVersions(id),
      query: {
        [CONFLUENCE_QUERY.limit]: String(limit),
        [CONFLUENCE_QUERY.sort]: CONFLUENCE_QUERY.versionsNewestFirst,
        ...(cursor === undefined ? {} : { [CONFLUENCE_QUERY.cursor]: cursor }),
      },
      operation: 'confluence.listPageVersions',
      kind: 'READ',
      access: 'METADATA',
      schema: pageVersionsSchema,
    }),
  );
}
