import type { GatewayCall, GatewayMeta } from '../call.js';
import type { BodyReadCall } from '../policy/content-access.js';
import { getPage, getPageVersionMetadata } from './pages.js';
import type { ConfluenceCore, ConfluenceGetPageOptions } from './pages.js';
import { searchPages } from './search.js';
import type { ConfluenceSearchQuery } from './search.js';
import { getSpace } from './spaces.js';
import type {
  ConfluenceBodySelection,
  ConfluenceList,
  ConfluenceListOptions,
  ConfluencePage,
  ConfluencePageSummary,
  ConfluencePageVersionMetadata,
  ConfluenceSpace,
  ConfluenceVersion,
} from './types.js';
import { listPageVersions } from './versions.js';

export type { ConfluenceCore, ConfluenceGetPageOptions } from './pages.js';
export type { ConfluenceSearchQuery } from './search.js';

/**
 * The body selections `getPage` accepts for a call (S15-DR-016): any representation for a
 * user-mode `SOURCE_IMPORT` or `DISPLAY_READ`, otherwise only `none`. A call whose class or mode
 * is not a literal (a plain `GatewayCall`) gets `none`, so the default is the safe one.
 */
export type ConfluenceBodyFor<C extends Pick<GatewayCall, 'operationClass' | 'as'>> = [C] extends [
  BodyReadCall,
]
  ? ConfluenceBodySelection
  : 'none';

/**
 * Read-only Confluence client (S15 design §4.1, S15-DR-041): it has no mutating methods and sends
 * only `GET`. Every method runs through the gateway pipeline under the call's principal policy.
 */
export type ConfluenceClient<C extends GatewayCall = GatewayCall> = {
  getPage<B extends ConfluenceBodyFor<C>>(
    pageId: string,
    options: ConfluenceGetPageOptions<B>,
  ): Promise<{ readonly page: ConfluencePage<B>; readonly meta: GatewayMeta }>;
  getPageVersionMetadata(
    pageId: string,
  ): Promise<ConfluencePageVersionMetadata & { readonly meta: GatewayMeta }>;
  listPageVersions(
    pageId: string,
    options?: ConfluenceListOptions,
  ): Promise<ConfluenceList<ConfluenceVersion>>;
  getSpace(
    spaceIdOrKey: string,
  ): Promise<{ readonly space: ConfluenceSpace; readonly meta: GatewayMeta }>;
  searchPages(query: ConfluenceSearchQuery): Promise<ConfluenceList<ConfluencePageSummary>>;
};

/** The client's methods, for the read-only checks (S15-DR-041). */
export const CONFLUENCE_CLIENT_METHODS = [
  'getPage',
  'getPageVersionMetadata',
  'listPageVersions',
  'getSpace',
  'searchPages',
] as const satisfies readonly (keyof ConfluenceClient)[];

/**
 * Binds a Confluence client to one gateway call. Pass the call as a literal (or `as const`) so its
 * class and mode stay literal types; only then can a user-mode import or display read ask for a
 * body. The call is copied, so changing the object afterwards changes nothing.
 */
export function createConfluenceClient<const C extends GatewayCall>(
  core: ConfluenceCore,
  call: C,
): ConfluenceClient<C> {
  const source: GatewayCall = call;
  const bound: GatewayCall = Object.freeze({ ...source });
  return Object.freeze({
    getPage: <B extends ConfluenceBodyFor<C>>(
      pageId: string,
      options: ConfluenceGetPageOptions<B>,
    ) => getPage(core, bound, pageId, options),
    getPageVersionMetadata: (pageId: string) => getPageVersionMetadata(core, bound, pageId),
    listPageVersions: (pageId: string, options?: ConfluenceListOptions) =>
      listPageVersions(core, bound, pageId, options),
    getSpace: (spaceIdOrKey: string) => getSpace(core, bound, spaceIdOrKey),
    searchPages: (query: ConfluenceSearchQuery) => searchPages(core, bound, query),
  });
}
