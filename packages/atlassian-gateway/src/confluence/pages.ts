import type { GatewayCall, GatewayMeta } from '../call.js';
import { GatewayError } from '../errors/gateway-error.js';
import type { ResponseSchema } from '../http/json-body.js';
import type { GatewayCore } from '../http/request.js';
import { SIZE_CAPS } from '../http/size-guard.js';
import { CONFLUENCE_PATHS, CONFLUENCE_QUERY } from './endpoints.js';
import { confluenceIdParam, versionParam } from './ids.js';
import { pageSchema, pageVersionMetadataSchema } from './schemas.js';
import type { PageRead } from './schemas.js';
import type {
  ConfluenceBodySelection,
  ConfluencePage,
  ConfluencePageVersionMetadata,
} from './types.js';

/** The part of the gateway core a Confluence client uses. */
export type ConfluenceCore = Pick<GatewayCore, 'execute'>;

export type ConfluenceGetPageOptions<B extends ConfluenceBodySelection> = {
  readonly body: B;
  /** A published version number; omitted for the current version. */
  readonly version?: number;
};

const BODY_SELECTIONS: Readonly<Record<ConfluenceBodySelection, true>> = {
  atlas_doc_format: true,
  storage: true,
  none: true,
};

/**
 * `getPage` (S15-DR-040). A body read is `access: 'BODY'`, so the pipeline refuses it before any
 * I/O unless the call is a user-mode import or display read, and it gets the 5 MiB page-body cap.
 * A trashed or deleted page is `NOT_FOUND`, whether the upstream answers 404 or reports the status.
 */
export async function getPage<B extends ConfluenceBodySelection>(
  core: ConfluenceCore,
  call: GatewayCall,
  pageId: string,
  options: ConfluenceGetPageOptions<B>,
): Promise<{ readonly page: ConfluencePage<B>; readonly meta: GatewayMeta }> {
  const id = confluenceIdParam(pageId);
  const selection: ConfluenceBodySelection = options.body;
  if (!Object.hasOwn(BODY_SELECTIONS, selection)) throw new GatewayError('VALIDATION_FAILED');
  const query: Record<string, string> = {};
  if (selection !== 'none') query[CONFLUENCE_QUERY.bodyFormat] = selection;
  if (options.version !== undefined) {
    query[CONFLUENCE_QUERY.version] = versionParam(options.version);
  }
  const schema: ResponseSchema<PageRead<B>> = pageSchema(options.body);
  const { value, meta } = await core.execute(call, {
    product: 'CONFLUENCE',
    method: 'GET',
    path: CONFLUENCE_PATHS.page(id),
    ...(Object.keys(query).length === 0 ? {} : { query }),
    operation: 'confluence.getPage',
    kind: 'READ',
    access: selection === 'none' ? 'METADATA' : 'BODY',
    ...(selection === 'none' ? {} : { sizeCapBytes: SIZE_CAPS.CONFLUENCE_PAGE_BODY }),
    schema,
  });
  if (!value.found) throw new GatewayError('NOT_FOUND');
  return { page: value.page, meta };
}

/**
 * `getPageVersionMetadata` (S15-DR-016): version and status only, never a body, so the app may
 * call it. Trashed pages are included in the read and report `status: 'trashed'`.
 */
export async function getPageVersionMetadata(
  core: ConfluenceCore,
  call: GatewayCall,
  pageId: string,
): Promise<ConfluencePageVersionMetadata & { readonly meta: GatewayMeta }> {
  const id = confluenceIdParam(pageId);
  const { value, meta } = await core.execute(call, {
    product: 'CONFLUENCE',
    method: 'GET',
    path: CONFLUENCE_PATHS.page(id),
    query: { [CONFLUENCE_QUERY.status]: CONFLUENCE_QUERY.versionMetadataStatuses },
    operation: 'confluence.getPageVersionMetadata',
    kind: 'READ',
    access: 'METADATA',
    schema: pageVersionMetadataSchema,
  });
  return { ...value, meta };
}
