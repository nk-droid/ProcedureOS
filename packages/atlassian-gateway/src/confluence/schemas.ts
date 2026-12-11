import { formatInstant } from '@procedureos/contracts';
import type { Instant } from '@procedureos/contracts';
import { z } from 'zod';
import { CONFLUENCE_ID_PATTERN, CONFLUENCE_PAGING } from './endpoints.js';
import type {
  ConfluenceBodySelection,
  ConfluencePage,
  ConfluencePageStatus,
  ConfluencePageSummary,
  ConfluencePageVersionMetadata,
  ConfluenceSpace,
  ConfluenceVersion,
} from './types.js';

/**
 * Response-side Confluence API shapes (design §4.1: lenient on unknown fields, strict on the fields
 * used). `z.object` drops fields it does not name, so nothing unlisted, a body included, reaches a
 * result. SPK-03 has not run, so every shape here is assumed from the S15 design and the public
 * v2 API reference; this file and `endpoints.ts` are the only places those assumptions live.
 * A body that fails a schema is `SOURCE_UNAVAILABLE` (design §5.3 "body invalid").
 */

const MAX_TEXT = 2_000;
const MAX_URL = 2_048;

const id = z.string().regex(CONFLUENCE_ID_PATTERN);
const accountId = z.string().min(1).max(128);
const title = z.string().max(MAX_TEXT);

/** ISO-8601 with an offset, normalized to an `Instant`. [VERIFY: SPK-03 Q11 timestamp format] */
const instant = z.iso
  .datetime({ offset: true })
  .transform((value): Instant => formatInstant(new Date(value)));

/** A site-relative path such as `/spaces/QS/pages/123`; never protocol-relative. */
const webPath = z
  .string()
  .max(MAX_URL)
  .regex(/^\/(?![/\\])\S*$/);

function isPlainHttpsBase(value: string): boolean {
  try {
    const url = new URL(value);
    return (
      url.protocol === 'https:' &&
      url.username === '' &&
      url.password === '' &&
      url.search === '' &&
      url.hash === ''
    );
  } catch {
    return false;
  }
}

/** The site base, e.g. `https://<site>/wiki`, used only to build a display link. */
const siteBase = z.string().max(MAX_URL).refine(isPlainHttpsBase);

const webUrlOf = (base: string | undefined, path: string): { webUrl?: string } =>
  base === undefined ? {} : { webUrl: `${base.replace(/\/+$/, '')}${path}` };

/**
 * Upstream status vocabulary. [VERIFY: SPK-03 Q11 status values, including archived] Unknown
 * values map to `unknown` rather than failing, so a new upstream status cannot stop detection.
 */
const UPSTREAM_STATUSES: Readonly<Record<string, ConfluencePageStatus>> = {
  current: 'current',
  archived: 'archived',
  draft: 'draft',
  trashed: 'trashed',
  deleted: 'deleted',
};

export function toPageStatus(value: string): ConfluencePageStatus {
  return Object.hasOwn(UPSTREAM_STATUSES, value)
    ? (UPSTREAM_STATUSES[value] ?? 'unknown')
    : 'unknown';
}

const status = z.string().max(64).transform(toPageStatus);

/** Statuses `getPage` treats as `NOT_FOUND` (task T15-010 edge case). */
const GONE: ReadonlySet<ConfluencePageStatus> = new Set(['trashed', 'deleted']);

/**
 * Cursor pagination: the next page is named by `_links.next`, a relative link whose `cursor`
 * parameter the client sends back; the link itself is never followed. [VERIFY: SPK-03 cursor]
 */
export function cursorFromNext(next: string): string | undefined {
  let url: URL;
  try {
    url = new URL(next, 'https://confluence.invalid');
  } catch {
    return undefined;
  }
  const cursor = url.searchParams.get('cursor');
  return cursor !== null &&
    cursor.length > 0 &&
    cursor.length <= CONFLUENCE_PAGING.maxCursorLength &&
    !/\p{Cc}/u.test(cursor)
    ? cursor
    : undefined;
}

const nextLinks = z
  .object({
    next: z
      .string()
      .max(MAX_URL * 4)
      .optional(),
    base: siteBase.optional(),
  })
  .optional();

/** One page of a list, with the cursor of the next page when there is one. */
export type ListPage<T> = { readonly items: readonly T[]; readonly nextCursor?: string };

function withCursor<T>(
  items: readonly T[],
  next: string | undefined,
  ctx: z.RefinementCtx,
): ListPage<T> {
  if (next === undefined) return { items };
  const nextCursor = cursorFromNext(next);
  if (nextCursor === undefined) {
    ctx.addIssue({ code: 'custom', message: 'next link without a usable cursor' });
    return { items };
  }
  return { items, nextCursor };
}

/** v2 page version object. [VERIFY: SPK-03 Q11] */
const pageVersion = z.object({
  number: z.number().int().positive(),
  createdAt: instant,
  authorId: accountId.optional(),
  minorEdit: z.boolean().optional(),
});
type PageVersion = z.output<typeof pageVersion>;

function versionMetadata(
  raw: { id: string; spaceId: string; status: ConfluencePageStatus },
  version: PageVersion,
): ConfluencePageVersionMetadata {
  return {
    pageId: raw.id,
    spaceId: raw.spaceId,
    status: raw.status,
    version: version.number,
    versionCreatedAt: version.createdAt,
    ...(version.authorId === undefined ? {} : { versionAuthorAccountId: version.authorId }),
    ...(version.minorEdit === undefined ? {} : { minorEdit: version.minorEdit }),
  };
}

/** `GET /pages/{id}` without a body. [VERIFY: SPK-03 Q11, Q13] */
export const pageVersionMetadataSchema = z
  .object({ id, spaceId: id, status, version: pageVersion })
  .transform((raw): ConfluencePageVersionMetadata => versionMetadata(raw, raw.version));

/** `body.<format>` of a v2 page. [VERIFY: SPK-03 Q10 ADF as JSON text] */
const bodyValue = z.object({ representation: z.string().max(64).optional(), value: z.string() });

/** A page read, or `GONE` for a trashed or deleted page. */
export type PageRead<B extends ConfluenceBodySelection> =
  { readonly found: true; readonly page: ConfluencePage<B> } | { readonly found: false };

/** `GET /pages/{id}[?body-format=…]`. [VERIFY: SPK-03 Q10, Q11, Q12] */
export function pageSchema<B extends ConfluenceBodySelection>(format: B) {
  return z
    .object({
      id,
      spaceId: id,
      status,
      title,
      createdAt: instant.optional(),
      authorId: accountId.optional(),
      version: pageVersion,
      body: z
        .object({ storage: bodyValue.optional(), atlas_doc_format: bodyValue.optional() })
        .optional(),
      _links: z.object({ webui: webPath, base: siteBase.optional() }),
    })
    .transform((raw, ctx): PageRead<B> => {
      if (GONE.has(raw.status)) return { found: false };
      const requested: ConfluenceBodySelection = format;
      let body: ConfluencePage['body'] = null;
      if (requested !== 'none') {
        const value = raw.body?.[requested];
        if (value === undefined || (value.representation ?? requested) !== requested) {
          ctx.addIssue({ code: 'custom', message: 'requested body representation missing' });
          return z.NEVER;
        }
        body = { representation: requested, value: value.value };
      }
      const page = {
        ...versionMetadata(raw, raw.version),
        title: raw.title,
        ...(raw.createdAt === undefined ? {} : { createdAt: raw.createdAt }),
        ...(raw.authorId === undefined ? {} : { createdByAccountId: raw.authorId }),
        webPath: raw._links.webui,
        ...webUrlOf(raw._links.base, raw._links.webui),
        body,
      };
      return { found: true, page: page as ConfluencePage<B> };
    });
}

/** `GET /pages/{id}/versions`. [VERIFY: SPK-03 Q11, Q12] */
export const pageVersionsSchema = z
  .object({
    results: z.array(
      z.object({
        number: z.number().int().positive(),
        createdAt: instant,
        authorId: accountId.optional(),
        minorEdit: z.boolean().optional(),
      }),
    ),
    _links: nextLinks,
  })
  .transform((raw, ctx): ListPage<ConfluenceVersion> => {
    const items = raw.results.map((v): ConfluenceVersion => ({
      version: v.number,
      createdAt: v.createdAt,
      ...(v.authorId === undefined ? {} : { authorAccountId: v.authorId }),
      ...(v.minorEdit === undefined ? {} : { minorEdit: v.minorEdit }),
    }));
    return withCursor(items, raw._links?.next, ctx);
  });

/** v2 space object. [VERIFY: SPK-03 Q14] */
const space = z
  .object({
    id,
    key: z.string().min(1).max(255),
    name: z.string().max(MAX_TEXT),
    homepageId: id.nullish(),
  })
  .transform((raw): ConfluenceSpace => ({
    spaceId: raw.id,
    key: raw.key,
    name: raw.name,
    ...(raw.homepageId === undefined || raw.homepageId === null
      ? {}
      : { homepageId: raw.homepageId }),
  }));

/** `GET /spaces/{id}`. */
export const spaceSchema = space;

/** `GET /spaces?keys=…`; the client picks the exact key match. */
export const spacesByKeySchema = z.object({
  results: z.array(space).max(CONFLUENCE_PAGING.maxPageSize),
});

/** A v1 numeric ID, normalized to the v2 string form. */
const legacyId = z.union([
  id,
  z
    .number()
    .int()
    .nonnegative()
    .max(Number.MAX_SAFE_INTEGER)
    .transform((n) => String(n)),
]);

/**
 * `GET /wiki/rest/api/content/search` (v1) with `expand=space,version`.
 * [VERIFY: SPK-03 Q14 v1 search shape and numeric space ids]
 */
export const contentSearchSchema = z
  .object({
    results: z.array(
      z.object({
        id,
        type: z.string().max(64),
        status,
        title,
        space: z.object({ id: legacyId.optional(), key: z.string().min(1).max(255) }).optional(),
        version: z
          .object({ number: z.number().int().positive(), when: instant.optional() })
          .optional(),
        _links: z.object({ webui: webPath.optional() }).optional(),
      }),
    ),
    _links: nextLinks,
  })
  .transform((raw, ctx): ListPage<ConfluencePageSummary> => {
    const base = raw._links?.base;
    const items = raw.results
      .filter((hit) => hit.type === 'page')
      .map((hit): ConfluencePageSummary => {
        const path = hit._links?.webui;
        return {
          pageId: hit.id,
          title: hit.title,
          status: hit.status,
          ...(hit.space?.id === undefined ? {} : { spaceId: hit.space.id }),
          ...(hit.space === undefined ? {} : { spaceKey: hit.space.key }),
          ...(hit.version === undefined ? {} : { version: hit.version.number }),
          ...(hit.version?.when === undefined ? {} : { lastModifiedAt: hit.version.when }),
          ...(path === undefined ? {} : { webPath: path, ...webUrlOf(base, path) }),
        };
      });
    return withCursor(items, raw._links?.next, ctx);
  });
