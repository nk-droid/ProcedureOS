import { describe, expect, it } from 'vitest';
import { posKeys } from '../keys.js';
import {
  DETAIL_STALE_TIME_MS,
  GC_TIME_MS,
  LIST_STALE_TIME_MS,
  createPosQueryClient,
  staleTimeFor,
} from '../queryClient.js';

describe('query keys', () => {
  it('are [name, params], with the page appended when paginated', () => {
    const params = { resources: [], includeTenant: true };
    expect(posKeys.query('getMyCapabilities', params)).toEqual(['getMyCapabilities', params]);
    expect(posKeys.query('getMyCapabilities', params, { limit: 50 })).toEqual([
      'getMyCapabilities',
      params,
      { limit: 50 },
    ]);
    expect(posKeys.all('listMyTasks')).toEqual(['listMyTasks']);
  });
});

describe('query client defaults (S17-DR-010)', () => {
  it('keeps lists fresh for 30 s and detail views for 10 s', () => {
    expect(staleTimeFor(['listMyTasks', {}])).toBe(LIST_STALE_TIME_MS);
    expect(staleTimeFor(['getExecutionSummary', {}])).toBe(DETAIL_STALE_TIME_MS);
    expect(LIST_STALE_TIME_MS).toBe(30_000);
    expect(DETAIL_STALE_TIME_MS).toBe(10_000);
  });

  it('collects unused entries after 5 minutes and refetches on focus', () => {
    const queries = createPosQueryClient().getDefaultOptions().queries;
    expect(GC_TIME_MS).toBe(300_000);
    expect(queries?.gcTime).toBe(GC_TIME_MS);
    expect(queries?.refetchOnWindowFocus).toBe(true);
    expect(queries?.refetchIntervalInBackground).toBe(false);
  });

  it('applies the S17-DR-008 retry policy to queries and none to commands', () => {
    const defaults = createPosQueryClient().getDefaultOptions();
    expect(typeof defaults.queries?.retry).toBe('function');
    expect(defaults.mutations?.retry).toBe(false);
  });
});
