import { describe, expect, it } from 'vitest';
import type { Instant } from '@procedureos/contracts';
import type { GatewayMeta } from '../call.js';
import { GatewayError } from '../errors/gateway-error.js';
import type { GatewayResult } from '../http/request.js';
import { collectPages, listLimits } from './paging.js';
import type { ListPage } from './schemas.js';

const meta = (second: number, durationMs = 10): GatewayMeta => ({
  retrievedAt: `2026-12-10T12:00:${String(second).padStart(2, '0')}.000Z` as Instant,
  principalUsed: 'USER',
  transport: 'FORGE_REMOTE',
  durationMs,
  accessContext: 'INVOKING_USER',
});

type Call = { readonly cursor: string | undefined; readonly limit: number };

/** Serves `pages` in order and records each request's cursor and limit. */
function scripted(pages: readonly ListPage<number>[]) {
  const calls: Call[] = [];
  const fetch = (cursor: string | undefined, limit: number) => {
    calls.push({ cursor, limit });
    const page = pages[calls.length - 1];
    if (page === undefined) return Promise.reject(new Error('no more pages scripted'));
    return Promise.resolve<GatewayResult<ListPage<number>>>({
      value: page,
      meta: meta(calls.length),
    });
  };
  return { calls, fetch };
}

const range = (from: number, count: number): number[] =>
  Array.from({ length: count }, (_, i) => from + i);

describe('listLimits', () => {
  it('defaults to 25 per page and 250 in total', () => {
    expect(listLimits()).toEqual({ pageSize: 25, maxResults: 250 });
  });

  it('clamps integers into range (design §5.5)', () => {
    expect(listLimits({ pageSize: 0, maxResults: -3 })).toEqual({ pageSize: 1, maxResults: 1 });
    expect(listLimits({ pageSize: 500, maxResults: 5_000 })).toEqual({
      pageSize: 100,
      maxResults: 1_000,
    });
  });

  it('rejects non-integers', () => {
    for (const bad of [1.5, Number.NaN, Number.POSITIVE_INFINITY]) {
      expect(() => listLimits({ pageSize: bad })).toThrow(GatewayError);
      expect(() => listLimits({ maxResults: bad })).toThrow(GatewayError);
    }
  });
});

describe('collectPages', () => {
  it('returns a single complete page untruncated', async () => {
    const { calls, fetch } = scripted([{ items: [1, 2] }]);
    await expect(collectPages({ pageSize: 25, maxResults: 250 }, fetch)).resolves.toEqual({
      items: [1, 2],
      resultCount: 2,
      truncated: false,
      pagesFetched: 1,
      meta: meta(1),
    });
    expect(calls).toEqual([{ cursor: undefined, limit: 25 }]);
  });

  it('follows cursors to the end, keeping the first retrievedAt and summing durations', async () => {
    const { calls, fetch } = scripted([
      { items: range(0, 2), nextCursor: 'c1' },
      { items: range(2, 2), nextCursor: 'c2' },
      { items: [4] },
    ]);
    const list = await collectPages({ pageSize: 2, maxResults: 250 }, fetch);
    expect(list).toMatchObject({ items: range(0, 5), truncated: false, pagesFetched: 3 });
    expect(list.meta).toEqual({ ...meta(1), durationMs: 30 });
    expect(calls.map((c) => c.cursor)).toEqual([undefined, 'c1', 'c2']);
  });

  it('stops at maxResults, asks only for what remains and reports truncation', async () => {
    const { calls, fetch } = scripted([
      { items: range(0, 2), nextCursor: 'c1' },
      { items: range(2, 1), nextCursor: 'c2' },
    ]);
    const list = await collectPages({ pageSize: 2, maxResults: 3 }, fetch);
    expect(list).toMatchObject({ items: [0, 1, 2], resultCount: 3, truncated: true });
    expect(calls.map((c) => c.limit)).toEqual([2, 1]);
  });

  it('drops items an upstream returned past the cap and reports truncation', async () => {
    const { fetch } = scripted([{ items: range(0, 10) }]);
    await expect(collectPages({ pageSize: 5, maxResults: 5 }, fetch)).resolves.toMatchObject({
      items: range(0, 5),
      truncated: true,
    });
  });

  it('stops on an empty page or a repeated cursor instead of looping', async () => {
    const empty = scripted([
      { items: [1], nextCursor: 'a' },
      { items: [], nextCursor: 'b' },
    ]);
    await expect(collectPages({ pageSize: 5, maxResults: 50 }, empty.fetch)).resolves.toMatchObject(
      { items: [1], truncated: true, pagesFetched: 2 },
    );
    const stuck = scripted([
      { items: [1], nextCursor: 'same' },
      { items: [2], nextCursor: 'same' },
    ]);
    await expect(collectPages({ pageSize: 5, maxResults: 50 }, stuck.fetch)).resolves.toMatchObject(
      { items: [1, 2], truncated: true, pagesFetched: 2 },
    );
  });

  it('never makes more than 50 requests for one list', async () => {
    const pages = range(0, 60).map((i) => ({ items: [i], nextCursor: `c${String(i)}` }));
    const { calls, fetch } = scripted(pages);
    const list = await collectPages({ pageSize: 1, maxResults: 1_000 }, fetch);
    expect(calls).toHaveLength(50);
    expect(list).toMatchObject({ resultCount: 50, truncated: true, pagesFetched: 50 });
  });

  it('fails the whole list when any page fails', async () => {
    const { fetch } = scripted([{ items: [1], nextCursor: 'c1' }]);
    await expect(collectPages({ pageSize: 1, maxResults: 10 }, fetch)).rejects.toThrow(
      'no more pages scripted',
    );
  });
});
