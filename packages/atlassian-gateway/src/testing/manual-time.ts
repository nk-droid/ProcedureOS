import { formatInstant } from '@procedureos/contracts';
import type { Clock, Instant } from '@procedureos/contracts';
import type { Scheduler } from '../../src/http/scheduler.js';

type Timer = { readonly at: number; readonly seq: number; readonly fn: () => void };

/** Lets queued promise callbacks (and web-stream internals) run to completion. */
export async function flush(): Promise<void> {
  for (let i = 0; i < 5; i += 1) {
    await new Promise<void>((resolve) => {
      setImmediate(resolve);
    });
  }
}

/** Clock and timers that move only when a test says so. */
export class ManualTime implements Clock, Scheduler {
  #ms: number;
  #seq = 0;
  #timers: Timer[] = [];

  constructor(start = '2026-12-10T12:00:00.000Z') {
    this.#ms = Date.parse(start);
  }

  now(): Instant {
    return formatInstant(new Date(this.#ms));
  }

  get ms(): number {
    return this.#ms;
  }

  get pendingTimers(): number {
    return this.#timers.length;
  }

  schedule(fn: () => void, ms: number): () => void {
    const timer: Timer = { at: this.#ms + Math.max(0, ms), seq: (this.#seq += 1), fn };
    this.#timers.push(timer);
    return () => {
      this.#timers = this.#timers.filter((t) => t !== timer);
    };
  }

  /** Moves time forward by `ms`, firing due timers in order and settling promises between them. */
  async advance(ms: number): Promise<void> {
    const target = this.#ms + ms;
    for (;;) {
      await flush();
      const next = this.#nextDue(target);
      if (next === undefined) break;
      this.#timers = this.#timers.filter((t) => t !== next);
      this.#ms = Math.max(this.#ms, next.at);
      next.fn();
    }
    this.#ms = target;
    await flush();
  }

  /** Advances timer by timer until `promise` settles; fails if nothing is left to run. */
  async run<T>(promise: Promise<T>, limitMs = 120_000): Promise<T> {
    const state = { settled: false };
    const tracked = promise.finally(() => {
      state.settled = true;
    });
    tracked.catch(() => undefined);
    const start = this.#ms;
    await flush();
    while (!state.settled) {
      const next = this.#nextDue(Number.POSITIVE_INFINITY);
      if (next === undefined) throw new Error('ManualTime.run: promise pending with no timers');
      if (next.at - start > limitMs) throw new Error('ManualTime.run: time limit exceeded');
      await this.advance(next.at - this.#ms);
    }
    return tracked;
  }

  #nextDue(limit: number): Timer | undefined {
    let next: Timer | undefined;
    for (const timer of this.#timers) {
      if (timer.at > limit) continue;
      if (
        next === undefined ||
        timer.at < next.at ||
        (timer.at === next.at && timer.seq < next.seq)
      ) {
        next = timer;
      }
    }
    return next;
  }
}
