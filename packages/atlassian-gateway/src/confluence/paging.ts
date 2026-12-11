import type { GatewayMeta } from '../call.js';
import { GatewayError } from '../errors/gateway-error.js';
import type { GatewayResult } from '../http/request.js';
import { CONFLUENCE_PAGING } from './endpoints.js';
import type { ListPage } from './schemas.js';
import type { ConfluenceList, ConfluenceListOptions } from './types.js';

export type ListLimits = { readonly pageSize: number; readonly maxResults: number };

function clamped(value: number | undefined, fallback: number, max: number): number {
  if (value === undefined) return fallback;
  if (!Number.isSafeInteger(value)) throw new GatewayError('VALIDATION_FAILED');
  return Math.min(Math.max(value, 1), max);
}

/** Page size and total cap, clamped as in design §5.5; a non-integer is `VALIDATION_FAILED`. */
export function listLimits(options: ConfluenceListOptions = {}): ListLimits {
  return {
    pageSize: clamped(
      options.pageSize,
      CONFLUENCE_PAGING.defaultPageSize,
      CONFLUENCE_PAGING.maxPageSize,
    ),
    maxResults: clamped(
      options.maxResults,
      CONFLUENCE_PAGING.defaultMaxResults,
      CONFLUENCE_PAGING.maxMaxResults,
    ),
  };
}

export type FetchListPage<T> = (
  cursor: string | undefined,
  limit: number,
) => Promise<GatewayResult<ListPage<T>>>;

/**
 * Follows cursors until the list ends or `maxResults` is reached (design §5.5). `truncated` is true
 * whenever more items may exist: a cursor remains, items past the cap were dropped, or the
 * upstream stopped making progress (an empty page or a repeated cursor). Any page failure throws,
 * so no partial list is returned as complete.
 */
export async function collectPages<T>(
  limits: ListLimits,
  fetchPage: FetchListPage<T>,
): Promise<ConfluenceList<T>> {
  const items: T[] = [];
  const metas: GatewayMeta[] = [];
  let cursor: string | undefined;
  let truncated = false;
  for (;;) {
    const remaining = limits.maxResults - items.length;
    const { value, meta } = await fetchPage(cursor, Math.min(limits.pageSize, remaining));
    metas.push(meta);
    items.push(...value.items.slice(0, remaining));
    const next = value.nextCursor;
    const dropped = value.items.length > remaining;
    if (next === undefined && !dropped) break;
    const stalled = value.items.length === 0 || next === cursor;
    if (
      next === undefined ||
      dropped ||
      stalled ||
      items.length >= limits.maxResults ||
      metas.length >= CONFLUENCE_PAGING.maxRequests
    ) {
      truncated = true;
      break;
    }
    cursor = next;
  }
  const [first] = metas;
  if (first === undefined) throw new GatewayError('INTERNAL_ERROR');
  return {
    items,
    resultCount: items.length,
    truncated,
    pagesFetched: metas.length,
    meta: { ...first, durationMs: metas.reduce((sum, m) => sum + m.durationMs, 0) },
  };
}
