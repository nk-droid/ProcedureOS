import { describe, expect, it } from 'vitest';
import { ManualTime, flush } from '../../test/support/manual-time.js';
import { ConcurrencyLimiter, DEFAULT_RATE_LIMIT, TokenBucketLimiter } from './rate-limiter.js';
import type { TokenReservation } from './rate-limiter.js';

const waits = (reservations: readonly TokenReservation[]): (number | string)[] =>
  reservations.map((r) => (r.granted ? r.waitMs : `refused:${String(r.retryAfterMs)}`));

describe('TokenBucketLimiter', () => {
  it('defaults to 10 requests/s with a burst of 20 (S15-DR-023)', () => {
    expect(DEFAULT_RATE_LIMIT).toEqual({ ratePerSecond: 10, burst: 20 });
  });

  it('lets a burst of 20 through, then spaces requests 100 ms apart', () => {
    const limiter = new TokenBucketLimiter(new ManualTime());
    const reservations = Array.from({ length: 23 }, () => limiter.reserve('t1:JIRA', 10_000));
    expect(waits(reservations)).toEqual([...new Array<number>(20).fill(0), 100, 200, 300]);
  });

  it('refills at the configured rate, never above the burst', async () => {
    const time = new ManualTime();
    const limiter = new TokenBucketLimiter(time);
    for (let i = 0; i < 20; i += 1) limiter.reserve('t1:JIRA', 0);
    expect(limiter.available('t1:JIRA')).toBe(0);
    await time.advance(500);
    expect(limiter.available('t1:JIRA')).toBe(5);
    await time.advance(60_000);
    expect(limiter.available('t1:JIRA')).toBe(20);
  });

  it('refuses without reserving when the wait exceeds what the caller can afford', () => {
    const limiter = new TokenBucketLimiter(new ManualTime(), { ratePerSecond: 1, burst: 1 });
    expect(limiter.reserve('k', 0)).toMatchObject({ granted: true, waitMs: 0 });
    expect(limiter.reserve('k', 999)).toEqual({ granted: false, retryAfterMs: 1_000 });
    expect(limiter.reserve('k', 1_000)).toMatchObject({ granted: true, waitMs: 1_000 });
    expect(limiter.reserve('k', 1_999)).toEqual({ granted: false, retryAfterMs: 2_000 });
  });

  it('returns a refunded reservation to the bucket once', () => {
    const limiter = new TokenBucketLimiter(new ManualTime(), { ratePerSecond: 1, burst: 1 });
    const first = limiter.reserve('k', 0);
    expect(limiter.available('k')).toBe(0);
    if (first.granted) {
      first.refund();
      first.refund();
    }
    expect(limiter.available('k')).toBe(1);
  });

  it('keeps tenants and products apart', () => {
    const limiter = new TokenBucketLimiter(new ManualTime(), { ratePerSecond: 1, burst: 2 });
    const keys = ['t1:JIRA', 't1:JIRA', 't1:JIRA', 't1:CONFLUENCE', 't2:JIRA'];
    expect(waits(keys.map((k) => limiter.reserve(k, 5_000)))).toEqual([0, 0, 1_000, 0, 0]);
  });

  it('rejects a nonsensical configuration', () => {
    const time = new ManualTime();
    expect(() => new TokenBucketLimiter(time, { ratePerSecond: 0, burst: 20 })).toThrow(RangeError);
    expect(() => new TokenBucketLimiter(time, { ratePerSecond: 10, burst: 0 })).toThrow(RangeError);
  });
});

describe('ConcurrencyLimiter', () => {
  it('caps requests in flight at 32 by default and serves waiters in order', async () => {
    const limiter = new ConcurrencyLimiter();
    const signal = new AbortController().signal;
    const held = await Promise.all(Array.from({ length: 32 }, () => limiter.acquire(signal)));
    expect(limiter.active).toBe(32);

    const order: string[] = [];
    const a = limiter.acquire(signal).then((release) => {
      order.push('a');
      return release;
    });
    const b = limiter.acquire(signal).then((release) => {
      order.push('b');
      return release;
    });
    await flush();
    expect(limiter.queued).toBe(2);
    expect(order).toEqual([]);

    held[0]?.();
    held[0]?.();
    await flush();
    expect(order).toEqual(['a']);
    expect(limiter.active).toBe(32);

    held[1]?.();
    await expect(b).resolves.toBeTypeOf('function');
    expect(order).toEqual(['a', 'b']);
    await expect(a).resolves.toBeTypeOf('function');
  });

  it('gives up a queued wait when its signal aborts', async () => {
    const limiter = new ConcurrencyLimiter(1);
    const release = await limiter.acquire(new AbortController().signal);
    const controller = new AbortController();
    const waiting = limiter.acquire(controller.signal);
    controller.abort();
    await expect(waiting).resolves.toBeNull();
    expect(limiter.queued).toBe(0);
    release?.();
    expect(limiter.active).toBe(0);
  });

  it('does not grant to an already aborted signal', async () => {
    const controller = new AbortController();
    controller.abort();
    await expect(new ConcurrencyLimiter(1).acquire(controller.signal)).resolves.toBeNull();
  });
});
