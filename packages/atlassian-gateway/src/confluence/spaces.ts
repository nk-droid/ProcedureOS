import type { GatewayCall, GatewayMeta } from '../call.js';
import { GatewayError } from '../errors/gateway-error.js';
import { CONFLUENCE_PATHS, CONFLUENCE_QUERY } from './endpoints.js';
import { confluenceIdParam, isConfluenceId, spaceKeyParam } from './ids.js';
import type { ConfluenceCore } from './pages.js';
import { spaceSchema, spacesByKeySchema } from './schemas.js';
import type { ConfluenceSpace } from './types.js';

/**
 * `getSpace` by numeric ID (`/spaces/{id}`) or by key (`/spaces?keys=`). An all-digit argument is
 * an ID. A key that matches no space exactly is `NOT_FOUND`.
 */
export async function getSpace(
  core: ConfluenceCore,
  call: GatewayCall,
  spaceIdOrKey: string,
): Promise<{ readonly space: ConfluenceSpace; readonly meta: GatewayMeta }> {
  if (isConfluenceId(spaceIdOrKey)) {
    const { value, meta } = await core.execute(call, {
      product: 'CONFLUENCE',
      method: 'GET',
      path: CONFLUENCE_PATHS.space(confluenceIdParam(spaceIdOrKey)),
      operation: 'confluence.getSpace',
      kind: 'READ',
      access: 'METADATA',
      schema: spaceSchema,
    });
    return { space: value, meta };
  }
  const key = spaceKeyParam(spaceIdOrKey);
  const { value, meta } = await core.execute(call, {
    product: 'CONFLUENCE',
    method: 'GET',
    path: CONFLUENCE_PATHS.spaces(),
    query: { [CONFLUENCE_QUERY.spaceKeys]: key },
    operation: 'confluence.getSpace',
    kind: 'READ',
    access: 'METADATA',
    schema: spacesByKeySchema,
  });
  const space = value.results.find((s) => s.key === key);
  if (space === undefined) throw new GatewayError('NOT_FOUND');
  return { space, meta };
}
