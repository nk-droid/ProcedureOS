import { formatInstant } from '@procedureos/contracts';
import type { Clock, Instant } from '@procedureos/contracts';

export type SystemClockOptions = {
  /** Wall-clock source in epoch milliseconds; `Date.now` when omitted. */
  readonly wallMs?: () => number;
  /**
   * Called on every read that observes wall time earlier than the previous read, with the size of
   * the regression in milliseconds. Telemetry wires this to `pos_clock_regressions_total`.
   */
  readonly onRegression?: (regressionMs: number) => void;
};

/**
 * Process clock (S02-DR-113). Instants are UTC with millisecond precision and never go backwards
 * within one instance: while wall time is behind the last reading, the last instant is returned.
 */
export class SystemClock implements Clock {
  readonly #wallMs: () => number;
  readonly #onRegression: ((regressionMs: number) => void) | undefined;
  #lastMs = Number.NEGATIVE_INFINITY;
  #lastInstant: Instant | undefined;
  #regressions = 0;

  constructor(options: SystemClockOptions = {}) {
    this.#wallMs = options.wallMs ?? Date.now;
    this.#onRegression = options.onRegression;
  }

  now(): Instant {
    const ms = this.#wallMs();
    if (this.#lastInstant !== undefined && ms <= this.#lastMs) {
      if (ms < this.#lastMs) {
        this.#regressions += 1;
        this.#onRegression?.(this.#lastMs - ms);
      }
      return this.#lastInstant;
    }
    this.#lastMs = ms;
    this.#lastInstant = formatInstant(new Date(ms));
    return this.#lastInstant;
  }

  /** Number of reads that observed a wall-clock regression. */
  get regressions(): number {
    return this.#regressions;
  }
}
