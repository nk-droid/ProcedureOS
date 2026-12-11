import type { GatewayMeta } from '../call.js';
import { GatewayError } from '../errors/gateway-error.js';
import type { GatewayResult } from '../http/request.js';
import type { JiraOperation } from './operation.js';
import type { JiraPage } from './types.js';

/** One offset-paged response (`startAt`/`maxResults`/`isLast`). */
export type OffsetPage<T> = { readonly values: readonly T[]; readonly isLast: boolean };

export type OffsetPaging<T> = {
  readonly pageSize: number;
  readonly cap: number;
  /** Identity of an item; an item seen on an earlier page counts once. */
  readonly key: (item: T) => string;
  readonly fetch: (startAt: number, maxResults: number) => Promise<GatewayResult<OffsetPage<T>>>;
};

/** Pages allowed beyond the cap's own page count before the list stops as truncated. */
const EXTRA_PAGES = 10;

/**
 * Collects an offset-paged list up to `cap` (S15-DR-027 semantics): `truncated` when the cap is
 * reached, or paging stops, while Jira says more remain. A failed page fails the whole list.
 */
export async function collectOffsetPages<T>(
  op: JiraOperation,
  paging: OffsetPaging<T>,
): Promise<JiraPage<T>> {
  const { pageSize, cap } = paging;
  const maxPages = Math.ceil(cap / pageSize) + EXTRA_PAGES;
  const items: T[] = [];
  const seen = new Set<string>();
  let first: GatewayMeta | undefined;
  let startAt = 0;
  let pagesFetched = 0;
  let more = true;
  while (more && items.length < cap && pagesFetched < maxPages) {
    const result = await paging.fetch(startAt, Math.min(pageSize, cap - items.length));
    first ??= result.meta;
    pagesFetched += 1;
    const { values, isLast } = result.value;
    for (const item of values) {
      const key = paging.key(item);
      if (seen.has(key)) continue;
      seen.add(key);
      items.push(item);
    }
    startAt += values.length;
    more = !isLast;
    // An empty page that is not the last cannot advance the offset: stop, truncated.
    if (values.length === 0) break;
  }
  if (first === undefined) throw new GatewayError('INTERNAL_ERROR');
  const kept = items.slice(0, cap);
  return {
    items: kept,
    resultCount: kept.length,
    truncated: more || items.length > cap,
    pagesFetched,
    meta: op.combine(first),
  };
}

/**
 * Runs `task` over `items` with at most `limit` in flight, keeping input order. The first failure
 * stops new tasks and rejects.
 */
export async function mapBounded<T, R>(
  items: readonly T[],
  limit: number,
  task: (item: T) => Promise<R>,
): Promise<R[]> {
  const results: R[] = [];
  let next = 0;
  let failed = false;
  const worker = async (): Promise<void> => {
    while (!failed && next < items.length) {
      const index = next;
      next += 1;
      try {
        results[index] = await task(items[index] as T);
      } catch (error) {
        failed = true;
        throw error;
      }
    }
  };
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, worker));
  return results;
}
