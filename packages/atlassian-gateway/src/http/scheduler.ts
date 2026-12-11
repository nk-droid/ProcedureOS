import type { Clock } from '@procedureos/contracts';

/**
 * Timer port for the HTTP core. Injected with the Clock so tests drive time explicitly; the
 * default uses the runtime's timers.
 */
export type Scheduler = {
  /** Runs `fn` once after `ms`; the returned function cancels it. */
  schedule(fn: () => void, ms: number): () => void;
};

export const systemScheduler: Scheduler = {
  schedule(fn, ms) {
    const timer = setTimeout(fn, Math.max(0, ms));
    return () => {
      clearTimeout(timer);
    };
  },
};

/** Resolves `true` after `ms`, or `false` as soon as `signal` aborts. Never rejects. */
export function sleep(scheduler: Scheduler, ms: number, signal?: AbortSignal): Promise<boolean> {
  if (signal?.aborted === true) return Promise.resolve(false);
  return new Promise((resolve) => {
    const onAbort = (): void => {
      cancel();
      resolve(false);
    };
    const cancel = scheduler.schedule(() => {
      signal?.removeEventListener('abort', onAbort);
      resolve(true);
    }, ms);
    signal?.addEventListener('abort', onAbort, { once: true });
  });
}

/** Epoch milliseconds of the Clock's current instant. */
export function nowMs(clock: Clock): number {
  return Date.parse(clock.now());
}
