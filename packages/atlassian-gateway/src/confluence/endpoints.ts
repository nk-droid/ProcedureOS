/**
 * Request-side Confluence API shapes the client depends on: path templates, query parameters,
 * page limits and identifier formats. SPK-03 has not run yet (every question is OPEN), so each
 * entry below is an assumption from the S15 design, not an observation; this file and
 * `schemas.ts` (response shapes) are the only places they live.
 */

/** Numeric page, space and content IDs (S15-DR-019). */
export const CONFLUENCE_ID_PATTERN = /^[0-9]{1,20}$/;

/**
 * Space keys: alphanumeric, or `~` plus an account-style suffix for personal spaces. Commas and
 * quotes never match, so a key cannot split a `keys=` list or a CQL literal.
 * [VERIFY: SPK-03 personal space key format]
 */
export const SPACE_KEY_PATTERN = /^(?:[A-Za-z0-9]{1,255}|~[A-Za-z0-9_:-]{1,128})$/;

/** v2 REST paths (design §4.1, task T15-010 step 1). [VERIFY: SPK-03 Q10, Q11, Q13, Q14] */
export const CONFLUENCE_PATHS = Object.freeze({
  page: (pageId: string) => `/wiki/api/v2/pages/${pageId}`,
  pageVersions: (pageId: string) => `/wiki/api/v2/pages/${pageId}/versions`,
  space: (spaceId: string) => `/wiki/api/v2/spaces/${spaceId}`,
  spaces: () => '/wiki/api/v2/spaces',
  /**
   * v2 has no CQL search, so search uses the v1 content search with a fixed expansion that never
   * includes a body or an excerpt. [VERIFY: SPK-03 Q14 v1 CQL search still available]
   */
  contentSearch: () => '/wiki/rest/api/content/search',
});

/** Query parameter names and fixed values. [VERIFY: SPK-03 Q10, Q11, Q12] */
export const CONFLUENCE_QUERY = Object.freeze({
  /** `atlas_doc_format` (ADF) or `storage`; omitted for metadata-only reads. */
  bodyFormat: 'body-format',
  /** A historical version number (S04-DR-012). */
  version: 'version',
  /**
   * Comma-separated status filter. Version-metadata reads ask for trashed pages too, so a
   * trashed page reports `status='trashed'` instead of a 404.
   */
  status: 'status',
  versionMetadataStatuses: 'current,archived,trashed,deleted',
  /** Cursor pagination: the cursor comes from `_links.next` of the previous page. */
  cursor: 'cursor',
  limit: 'limit',
  sort: 'sort',
  versionsNewestFirst: '-modified-date',
  spaceKeys: 'keys',
  cql: 'cql',
  expand: 'expand',
  /** Space and version metadata only: no `body.*`, no excerpt. */
  searchExpand: 'space,version',
});

/** Per-request and total limits for paged reads. [VERIFY: SPK-03 v2 limit maximum] */
export const CONFLUENCE_PAGING = Object.freeze({
  defaultPageSize: 25,
  maxPageSize: 100,
  defaultMaxResults: 250,
  maxMaxResults: 1_000,
  /** Upper bound on requests per list call, whatever the upstream returns. */
  maxRequests: 50,
  maxCursorLength: 2_048,
});
