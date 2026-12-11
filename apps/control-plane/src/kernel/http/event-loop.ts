import { monitorEventLoopDelay } from 'node:perf_hooks';
import type { IntervalHistogram } from 'node:perf_hooks';

/** Current event-loop lag in milliseconds. */
export interface LagProbe {
  lagMs(): number;
}

/** Health turns 503 at this lag (S02-DR-125). */
export const MAX_HEALTHY_LAG_MS = 1_000;

/**
 * Event-loop delay p99 over fixed windows (design §8.4: 10 s). `lagMs()` returns the last
 * completed window, or the current one if it is already worse.
 */
export class EventLoopMonitor implements LagProbe {
  readonly #histogram: IntervalHistogram;
  readonly #windowMs: number;
  #timer: NodeJS.Timeout | undefined;
  #lastMs = 0;

  constructor(windowMs = 10_000) {
    this.#histogram = monitorEventLoopDelay({ resolution: 20 });
    this.#windowMs = windowMs;
  }

  start(): void {
    if (this.#timer !== undefined) return;
    this.#histogram.enable();
    this.#timer = setInterval(() => {
      this.#lastMs = this.#histogram.percentile(99) / 1e6;
      this.#histogram.reset();
    }, this.#windowMs);
    this.#timer.unref();
  }

  stop(): void {
    clearInterval(this.#timer);
    this.#timer = undefined;
    this.#histogram.disable();
  }

  lagMs(): number {
    const current = this.#histogram.count > 0 ? this.#histogram.percentile(99) / 1e6 : 0;
    return Math.max(this.#lastMs, current);
  }
}
