import { useCallback, useState } from 'react';
import { focusManager } from '@tanstack/react-query';

/**
 * Adaptive polling for non-terminal execution views (S17-DR-011, design §5.7.7):
 * `interval = min(15 s × 2^max(0, unchanged − 4), 120 s)` while visible and non-terminal, reset
 * to 15 s on any change or user action. Owner read models are polled; nothing here implies that
 * Atlassian events propagate instantly (SRS §2.4).
 */
export const POLL_BASE_MS = 15_000;
export const POLL_MAX_MS = 120_000;
/** Unchanged polls tolerated before the interval starts doubling. */
export const POLL_STEADY_POLLS = 4;

export function nextPollInterval(unchangedPolls: number): number {
  const doublings = Math.max(0, unchangedPolls - POLL_STEADY_POLLS);
  // 2^4 × 15 s already exceeds the ceiling, so cap the exponent to keep the arithmetic finite.
  return Math.min(POLL_BASE_MS * 2 ** Math.min(doublings, 4), POLL_MAX_MS);
}

/** Counts consecutive polls whose fingerprint did not change. */
export type PollTracker = {
  /** Records one settled fetch (idempotent per `updatedAt`); returns the unchanged count. */
  observe(fingerprint: unknown, updatedAt: number): number;
  /** A user action: the next poll is back at the base interval. */
  reset(): void;
  readonly unchanged: number;
};

export function createPollTracker(): PollTracker {
  let seen = false;
  let lastUpdatedAt = Number.NaN;
  let lastFingerprint: unknown;
  let unchanged = 0;
  return {
    observe(fingerprint, updatedAt) {
      if (updatedAt === lastUpdatedAt) return unchanged;
      unchanged = seen && Object.is(fingerprint, lastFingerprint) ? unchanged + 1 : 0;
      seen = true;
      lastFingerprint = fingerprint;
      lastUpdatedAt = updatedAt;
      return unchanged;
    },
    reset() {
      unchanged = 0;
    },
    get unchanged() {
      return unchanged;
    },
  };
}

export type PollingOptions<TData> = {
  /** Terminal states (completed, cancelled, …) stop polling. */
  readonly isTerminal: (data: TData) => boolean;
  /**
   * What counts as a change. Defaults to the data itself: TanStack's structural sharing keeps the
   * previous reference when a refetch returns deep-equal data.
   */
  readonly fingerprint?: (data: TData) => unknown;
  readonly enabled?: boolean;
};

/** The minimal query shape `refetchInterval` callbacks receive. */
export type PolledQuery<TData> = {
  readonly state: { readonly data: TData | undefined; readonly dataUpdatedAt: number };
};

/** Pure decision behind {@link usePolling}; `visible` is the page visibility. */
export function pollInterval<TData>(
  tracker: PollTracker,
  options: PollingOptions<TData>,
  query: PolledQuery<TData>,
  visible: boolean,
): number | false {
  const { data, dataUpdatedAt } = query.state;
  if (options.enabled === false || data === undefined) return false;
  const fingerprint = options.fingerprint === undefined ? data : options.fingerprint(data);
  const unchanged = tracker.observe(fingerprint, dataUpdatedAt);
  if (options.isTerminal(data) || !visible) return false;
  return nextPollInterval(unchanged);
}

export type RelativeTimeUnit = 'second' | 'minute' | 'hour' | 'day';

/**
 * Value and unit for `Intl.RelativeTimeFormat`, e.g. "Updated ‹relative time›": negative in the
 * past, positive in the future, `0` seconds ("now") within 10 s.
 */
export function relativeTimeParts(
  instant: number,
  now: number,
): { readonly value: number; readonly unit: RelativeTimeUnit } {
  const seconds = Math.round((instant - now) / 1000);
  const size = Math.abs(seconds);
  const sign = Math.sign(seconds);
  if (size < 60) return { value: size < 10 ? 0 : seconds, unit: 'second' };
  const minutes = Math.floor(size / 60);
  if (minutes < 60) return { value: sign * minutes, unit: 'minute' };
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return { value: sign * hours, unit: 'hour' };
  return { value: sign * Math.floor(hours / 24), unit: 'day' };
}

/**
 * Returns a `refetchInterval` for `useQuery` plus `reset` for user actions. Polling pauses while
 * the page is hidden; on return, `refetchOnWindowFocus` performs one refetch and polling resumes.
 */
export function usePolling<TData>(options: PollingOptions<TData>): {
  readonly refetchInterval: (query: PolledQuery<TData>) => number | false;
  readonly reset: () => void;
} {
  const [tracker] = useState(createPollTracker);
  const { isTerminal, fingerprint, enabled } = options;
  const refetchInterval = useCallback(
    (query: PolledQuery<TData>) =>
      pollInterval(
        tracker,
        {
          isTerminal,
          ...(fingerprint === undefined ? {} : { fingerprint }),
          ...(enabled === undefined ? {} : { enabled }),
        },
        query,
        focusManager.isFocused(),
      ),
    [tracker, isTerminal, fingerprint, enabled],
  );
  const reset = useCallback(() => {
    tracker.reset();
  }, [tracker]);
  return { refetchInterval, reset };
}
