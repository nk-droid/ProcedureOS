import type { JobBackoff } from '@procedureos/contracts';

/**
 * Full-jitter backoff for logical job attempts (S02-DR-087, S02-AC-031). After logical attempt `n`
 * fails, attempt `n + 1` runs after `random(0, min(cap, base·2^(n−1)))`, but never sooner than
 * 1 s, so `1 s ≤ d ≤ max(1 s, min(cap, base·2^(n−1)))`.
 */

/** Smallest delay between logical attempts. */
export const MIN_RETRY_DELAY_MS = 1_000;

/** Largest `capMs` a task may declare. */
export const MAX_BACKOFF_CAP_MS = 86_400_000;

/** Task default, as for event deliveries (S02-DR-082). */
export const DEFAULT_JOB_BACKOFF: JobBackoff = Object.freeze({ baseMs: 2_000, capMs: 900_000 });

/** `[0, 1)`, as `Math.random`; injectable for tests. */
export type RandomSource = () => number;

/** The upper bound of the jitter window after logical attempt `attempt` (1-based) failed. */
export function backoffCeilingMs(attempt: number, backoff: JobBackoff): number {
  if (!Number.isInteger(attempt) || attempt < 1) {
    throw new RangeError('attempt must be a positive integer');
  }
  return Math.min(backoff.capMs, backoff.baseMs * 2 ** (attempt - 1));
}

/** The delay before logical attempt `attempt + 1`, in whole milliseconds. */
export function retryDelayMs(
  attempt: number,
  backoff: JobBackoff,
  random: RandomSource = Math.random,
): number {
  const ceiling = backoffCeilingMs(attempt, backoff);
  const sample = random();
  // A source outside [0, 1) must not push the delay past the window.
  const unit = Number.isFinite(sample) ? Math.min(Math.max(sample, 0), 1 - Number.EPSILON) : 0;
  return Math.max(MIN_RETRY_DELAY_MS, Math.floor(unit * (Math.floor(ceiling) + 1)));
}

/** A problem with a backoff declaration, or `null` when it is usable. */
export function backoffProblem(backoff: JobBackoff): string | null {
  const { baseMs, capMs } = backoff;
  if (!Number.isInteger(baseMs) || baseMs < 1) return 'backoff.baseMs must be a positive integer';
  if (!Number.isInteger(capMs) || capMs < baseMs || capMs > MAX_BACKOFF_CAP_MS) {
    return `backoff.capMs must be an integer from baseMs to ${String(MAX_BACKOFF_CAP_MS)}`;
  }
  return null;
}
