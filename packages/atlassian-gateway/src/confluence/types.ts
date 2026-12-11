import type { Instant } from '@procedureos/contracts';
import type { GatewayMeta } from '../call.js';

/**
 * Confluence client result types (S15 design §4.1, S15-DR-040). Field names follow the gateway,
 * not the upstream JSON; `schemas.ts` maps one to the other. Only fields a consumer uses exist.
 */

/** ADF (`atlas_doc_format`, S04-D1 primary) or storage XHTML (S04 fallback). */
export const CONFLUENCE_BODY_FORMATS = ['atlas_doc_format', 'storage'] as const;
export type ConfluenceBodyFormat = (typeof CONFLUENCE_BODY_FORMATS)[number];

/** What `getPage` asks for: one body representation, or `none` for no body at all. */
export type ConfluenceBodySelection = ConfluenceBodyFormat | 'none';

/**
 * Page lifecycle status. `getPage` never returns `trashed` or `deleted` (those are `NOT_FOUND`);
 * version metadata reports them. Upstream values the gateway does not know become `unknown`.
 */
export const CONFLUENCE_PAGE_STATUSES = [
  'current',
  'archived',
  'draft',
  'trashed',
  'deleted',
  'unknown',
] as const;
export type ConfluencePageStatus = (typeof CONFLUENCE_PAGE_STATUSES)[number];

export type ConfluencePageBody<F extends ConfluenceBodyFormat = ConfluenceBodyFormat> = {
  readonly representation: F;
  /** As Confluence returned it: storage XHTML, or ADF as JSON text. S04 parses and normalizes. */
  readonly value: string;
};

/** Version and status of a page, never its body (S15-DR-016; S04 `ConfluencePageVersionMeta`). */
export type ConfluencePageVersionMetadata = {
  readonly pageId: string;
  readonly spaceId: string;
  readonly status: ConfluencePageStatus;
  readonly version: number;
  readonly versionCreatedAt: Instant;
  readonly versionAuthorAccountId?: string;
  readonly minorEdit?: boolean;
};

/**
 * A page (S15-DR-040). `body` is the requested representation, or `null` when `none` was
 * requested; the type follows the request, so a metadata read has no body to reach for.
 */
export type ConfluencePage<B extends ConfluenceBodySelection = ConfluenceBodySelection> =
  ConfluencePageVersionMetadata & {
    readonly title: string;
    readonly createdAt?: Instant;
    readonly createdByAccountId?: string;
    /** Site-relative web UI path, e.g. `/spaces/QS/pages/123/Title`. */
    readonly webPath: string;
    /** Absolute web URL, when the response carries the site base. */
    readonly webUrl?: string;
    readonly body: B extends ConfluenceBodyFormat ? ConfluencePageBody<B> : null;
  };

/** One published version of a page, without its body or message. */
export type ConfluenceVersion = {
  readonly version: number;
  readonly createdAt: Instant;
  readonly authorAccountId?: string;
  readonly minorEdit?: boolean;
};

export type ConfluenceSpace = {
  readonly spaceId: string;
  readonly key: string;
  readonly name: string;
  readonly homepageId?: string;
};

/** A search hit: identifying metadata only, never a body or an excerpt. */
export type ConfluencePageSummary = {
  readonly pageId: string;
  readonly title: string;
  readonly status: ConfluencePageStatus;
  readonly spaceId?: string;
  readonly spaceKey?: string;
  readonly version?: number;
  readonly lastModifiedAt?: Instant;
  readonly webPath?: string;
  readonly webUrl?: string;
};

export type ConfluenceListOptions = {
  /** Items per upstream request; default 25, at most 100. */
  readonly pageSize?: number;
  /** Items in total; default 250, at most 1,000. */
  readonly maxResults?: number;
};

/**
 * A paged read (design §4.1 `Page<T>`, S15-DR-028). `truncated` is true when more items may
 * exist than were returned. A failure on any page fails the whole call, so a partial list is never
 * presented as complete. `meta.retrievedAt` is the first page's, the oldest data in the list.
 */
export type ConfluenceList<T> = {
  readonly items: readonly T[];
  readonly resultCount: number;
  readonly truncated: boolean;
  readonly pagesFetched: number;
  readonly meta: GatewayMeta;
};
