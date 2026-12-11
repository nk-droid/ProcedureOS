import type { Clock } from '@procedureos/contracts';
import { nowMs } from './scheduler.js';

/**
 * Outbound throttling (S15-DR-023): a token bucket per (tenant, product) and a process-wide cap on
 * requests in flight. Both only decide; the request pipeline does the waiting.
 */

export type RateLimitConfig = {
  /** Sustained requests per second per key. */
  readonly ratePerSecond: number;
  /** Requests a full bucket allows at once. */
  readonly burst: number;
};

export const DEFAULT_RATE_LIMIT: RateLimitConfig = Object.freeze({ ratePerSecond: 10, burst: 20 });
export const DEFAULT_MAX_CONCURRENCY = 32;

/** Idle full buckets are dropped once this many keys exist. */
const PRUNE_ABOVE = 10_000;

export type TokenReservation =
  /** One request reserved; send after `waitMs`. `refund` returns it if the call is abandoned. */
  | { readonly granted: true; readonly waitMs: number; readonly refund: () => void }
  /** Nothing reserved: the wait would exceed what the caller can afford. */
  | { readonly granted: false; readonly retryAfterMs: number };

type Bucket = { tokens: number; updatedMs: number };

export class TokenBucketLimiter {
  readonly #clock: Clock;
  readonly #config: RateLimitConfig;
  readonly #buckets = new Map<string, Bucket>();

  constructor(clock: Clock, config: RateLimitConfig = DEFAULT_RATE_LIMIT) {
    if (!(config.ratePerSecond > 0) || !(config.burst >= 1)) {
      throw new RangeError('rate limit needs ratePerSecond > 0 and burst >= 1');
    }
    this.#clock = clock;
    this.#config = Object.freeze({ ...config });
  }

  get config(): RateLimitConfig {
    return this.#config;
  }

  /**
   * Reserves one request for `key` (usually `tenantId:product`). Waiters queue by reserving
   * ahead, so the bucket may go negative; a reservation that would wait longer than `maxWaitMs`
   * is refused instead.
   */
  reserve(key: string, maxWaitMs: number): TokenReservation {
    const bucket = this.#refill(key, nowMs(this.#clock));
    const { ratePerSecond, burst } = this.#config;
    const waitMs =
      bucket.tokens >= 1 ? 0 : Math.ceil(((1 - bucket.tokens) * 1_000) / ratePerSecond);
    if (waitMs > maxWaitMs) return { granted: false, retryAfterMs: waitMs };
    bucket.tokens -= 1;
    let refunded = false;
    return {
      granted: true,
      waitMs,
      refund: () => {
        if (refunded) return;
        refunded = true;
        bucket.tokens = Math.min(burst, bucket.tokens + 1);
      },
    };
  }

  /** Requests `key` could send right now without waiting (for diagnostics). */
  available(key: string): number {
    return Math.max(0, Math.floor(this.#refill(key, nowMs(this.#clock)).tokens));
  }

  #refill(key: string, now: number): Bucket {
    const { ratePerSecond, burst } = this.#config;
    const existing = this.#buckets.get(key);
    if (existing !== undefined) {
      const elapsed = Math.max(0, now - existing.updatedMs);
      existing.tokens = Math.min(burst, existing.tokens + (elapsed * ratePerSecond) / 1_000);
      existing.updatedMs = now;
      return existing;
    }
    if (this.#buckets.size >= PRUNE_ABOVE) this.#prune(now);
    const bucket: Bucket = { tokens: burst, updatedMs: now };
    this.#buckets.set(key, bucket);
    return bucket;
  }

  #prune(now: number): void {
    const { ratePerSecond, burst } = this.#config;
    for (const [key, bucket] of this.#buckets) {
      if (bucket.tokens + ((now - bucket.updatedMs) * ratePerSecond) / 1_000 >= burst) {
        this.#buckets.delete(key);
      }
    }
  }
}

/** Process-wide cap on upstream requests in flight; waiters are served first in, first out. */
export class ConcurrencyLimiter {
  readonly max: number;
  #active = 0;
  readonly #waiters: (() => void)[] = [];

  constructor(max: number = DEFAULT_MAX_CONCURRENCY) {
    if (!Number.isInteger(max) || max < 1) throw new RangeError('max concurrency must be >= 1');
    this.max = max;
  }

  get active(): number {
    return this.#active;
  }

  get queued(): number {
    return this.#waiters.length;
  }

  /** Resolves with a release function once a slot is free, or `null` if `signal` aborts first. */
  acquire(signal: AbortSignal): Promise<(() => void) | null> {
    if (signal.aborted) return Promise.resolve(null);
    if (this.#active < this.max) {
      this.#active += 1;
      return Promise.resolve(this.#releaser());
    }
    return new Promise((resolve) => {
      const grant = (): void => {
        signal.removeEventListener('abort', onAbort);
        this.#active += 1;
        resolve(this.#releaser());
      };
      const onAbort = (): void => {
        const index = this.#waiters.indexOf(grant);
        if (index >= 0) this.#waiters.splice(index, 1);
        resolve(null);
      };
      this.#waiters.push(grant);
      signal.addEventListener('abort', onAbort, { once: true });
    });
  }

  #releaser(): () => void {
    let released = false;
    return () => {
      if (released) return;
      released = true;
      this.#active -= 1;
      this.#waiters.shift()?.();
    };
  }
}
