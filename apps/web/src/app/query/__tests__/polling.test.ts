/** @vitest-environment jsdom */
import { QueryObserver, focusManager } from '@tanstack/react-query';
import type { QueryClient } from '@tanstack/react-query';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  POLL_BASE_MS,
  POLL_MAX_MS,
  createPollTracker,
  nextPollInterval,
  pollInterval,
  relativeTimeParts,
} from '../polling.js';
import type { PolledQuery, PollingOptions } from '../polling.js';
import { createPosQueryClient } from '../queryClient.js';

type Run = { readonly state: 'RUNNING' | 'COMPLETED'; readonly step: number };
const running: PollingOptions<Run> = { isTerminal: (run) => run.state === 'COMPLETED' };
const at = (data: Run | undefined, dataUpdatedAt: number): PolledQuery<Run> => ({
  state: { data, dataUpdatedAt },
});

describe('nextPollInterval (design §5.7.7)', () => {
  it.each([
    [0, 15_000],
    [4, 15_000],
    [5, 30_000],
    [6, 60_000],
    [7, 120_000],
    [8, 120_000],
    [1_000, 120_000],
  ])('after %i unchanged polls waits %i ms', (unchanged, expected) => {
    expect(nextPollInterval(unchanged)).toBe(expected);
  });
});

describe('poll tracker', () => {
  it('counts consecutive unchanged polls once per fetch and resets on change', () => {
    const tracker = createPollTracker();
    const same = { a: 1 };
    expect(tracker.observe(same, 1)).toBe(0);
    expect(tracker.observe(same, 1)).toBe(0);
    expect(tracker.observe(same, 2)).toBe(1);
    expect(tracker.observe(same, 3)).toBe(2);
    expect(tracker.observe({ a: 2 }, 4)).toBe(0);
  });

  it('resets on a user action', () => {
    const tracker = createPollTracker();
    for (let t = 1; t <= 8; t += 1) tracker.observe('x', t);
    expect(tracker.unchanged).toBe(7);
    tracker.reset();
    expect(tracker.unchanged).toBe(0);
  });
});

describe('pollInterval', () => {
  const run: Run = { state: 'RUNNING', step: 1 };

  it('does not poll before the first result, for terminal states or while hidden', () => {
    expect(pollInterval(createPollTracker(), running, at(undefined, 0), true)).toBe(false);
    const done: Run = { state: 'COMPLETED', step: 3 };
    expect(pollInterval(createPollTracker(), running, at(done, 1), true)).toBe(false);
    expect(pollInterval(createPollTracker(), running, at(run, 1), false)).toBe(false);
    expect(
      pollInterval(createPollTracker(), { ...running, enabled: false }, at(run, 1), true),
    ).toBe(false);
  });

  it('compares the fingerprint when one is given', () => {
    const tracker = createPollTracker();
    const options = { ...running, fingerprint: (r: Run) => r.step };
    pollInterval(tracker, options, at({ state: 'RUNNING', step: 1 }, 1), true);
    pollInterval(tracker, options, at({ state: 'RUNNING', step: 1 }, 2), true);
    expect(tracker.unchanged).toBe(1);
  });
});

describe('polling a query (S17-DR-011)', () => {
  let queryClient: QueryClient;
  let fetchTimes: number[];
  let unsubscribe: () => void;

  function observe(answer: (call: number) => Run): void {
    const tracker = createPollTracker();
    const observer = new QueryObserver<Run>(queryClient, {
      queryKey: ['getExecutionSummary', { runId: 'run_A' }],
      queryFn: () => {
        fetchTimes.push(Date.now());
        return Promise.resolve(answer(fetchTimes.length));
      },
      refetchInterval: (query) => pollInterval(tracker, running, query, focusManager.isFocused()),
    });
    unsubscribe = observer.subscribe(() => undefined);
  }

  const gaps = (): number[] => fetchTimes.slice(1).map((t, i) => t - (fetchTimes[i] ?? 0));

  beforeEach(() => {
    vi.useFakeTimers();
    queryClient = createPosQueryClient();
    queryClient.mount();
    fetchTimes = [];
  });

  afterEach(() => {
    unsubscribe();
    queryClient.unmount();
    focusManager.setFocused(undefined);
    vi.useRealTimers();
  });

  it('polls every 15 s, then doubles to a 120 s ceiling while nothing changes', async () => {
    observe(() => ({ state: 'RUNNING', step: 1 }));
    await vi.advanceTimersByTimeAsync(15 * 60_000);
    expect(gaps().slice(0, 9)).toEqual([
      POLL_BASE_MS,
      POLL_BASE_MS,
      POLL_BASE_MS,
      POLL_BASE_MS,
      POLL_BASE_MS,
      30_000,
      60_000,
      POLL_MAX_MS,
      POLL_MAX_MS,
    ]);
    expect(Math.max(...gaps())).toBe(POLL_MAX_MS);
  });

  it('returns to 15 s as soon as the data changes', async () => {
    observe((call) => ({ state: 'RUNNING', step: call < 8 ? 1 : 2 }));
    await vi.advanceTimersByTimeAsync(10 * 60_000);
    const changeAt = 7; // gap index of the poll that returned step 2
    expect(gaps()[changeAt - 1]).toBe(60_000);
    expect(gaps()[changeAt]).toBe(POLL_BASE_MS);
  });

  it('stops polling when the run reaches a terminal state mid-poll', async () => {
    observe((call) => ({ state: call < 3 ? 'RUNNING' : 'COMPLETED', step: call }));
    await vi.advanceTimersByTimeAsync(30 * 60_000);
    expect(fetchTimes).toHaveLength(3);
  });

  it('stops while the page is hidden and refetches once when it is shown again', async () => {
    observe(() => ({ state: 'RUNNING', step: 1 }));
    await vi.advanceTimersByTimeAsync(1);
    expect(fetchTimes).toHaveLength(1);
    focusManager.setFocused(false);
    await vi.advanceTimersByTimeAsync(3 * 60 * 60_000);
    expect(fetchTimes).toHaveLength(1);
    focusManager.setFocused(true);
    await vi.advanceTimersByTimeAsync(1);
    expect(fetchTimes).toHaveLength(2);
  });
});

describe('relativeTimeParts', () => {
  it.each([
    [0, 0, 'second'],
    [9_000, 0, 'second'],
    [30_000, -30, 'second'],
    [90_000, -1, 'minute'],
    [2 * 3_600_000, -2, 'hour'],
    [3 * 86_400_000, -3, 'day'],
  ])('%i ms ago is %i %s', (elapsed, value, unit) => {
    expect(relativeTimeParts(1_000_000_000 - elapsed, 1_000_000_000)).toEqual({ value, unit });
  });

  it.each([
    [5_000, 0, 'second'],
    [30_000, 30, 'second'],
    [90_000, 1, 'minute'],
    [2 * 3_600_000, 2, 'hour'],
    [3 * 86_400_000, 3, 'day'],
  ])('%i ms ahead is in %i %s', (ahead, value, unit) => {
    expect(relativeTimeParts(1_000_000_000 + ahead, 1_000_000_000)).toEqual({ value, unit });
  });
});
