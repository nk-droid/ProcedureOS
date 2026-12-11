import { FitSigner, FixedClock } from '@procedureos/kernel/testing';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { JwksCache, parseKeySet, parseMaxAgeMs } from './jwks-cache.js';
import type { JwksCacheEvent, JwksCacheOptions } from './jwks-cache.js';

const START = '2026-12-11T09:00:00.000Z';
const MINUTE = 60_000;
const HOUR = 60 * MINUTE;

let signer: FitSigner;
let clock: FixedClock;
let events: JwksCacheEvent[];

beforeAll(async () => {
  signer = await FitSigner.start();
});

afterAll(async () => {
  await signer.stop();
});

afterEach(() => {
  signer.setJwksMode('ok');
  signer.setCacheControl('max-age=3600');
});

function makeCache(overrides: Partial<JwksCacheOptions> = {}): JwksCache {
  clock = new FixedClock(START);
  events = [];
  return new JwksCache({
    url: signer.jwksUrl,
    clock,
    allowInsecureHttp: true,
    timeoutMs: 300,
    onEvent: (event) => {
      events.push(event);
    },
    ...overrides,
  });
}

async function requestsDuring(fn: () => Promise<unknown>): Promise<number> {
  const before = signer.jwksRequests;
  await fn();
  return signer.jwksRequests - before;
}

const failures = (): string[] =>
  events.flatMap((e) => (e.type === 'jwks.refresh_failed' ? [e.reason] : []));

describe('JwksCache state machine (S02 design §5.1)', () => {
  it('fetches once when cold and then serves keys from memory', async () => {
    const cache = makeCache();
    expect(cache.state).toBe('COLD');
    const fetched = await requestsDuring(async () => {
      await expect(cache.getKey(signer.currentKid, 'RS256')).resolves.toMatchObject({
        status: 'KEY',
      });
      await cache.getKey(signer.currentKid, 'RS256');
      await cache.getKey(signer.currentKid, 'RS256');
    });
    expect(fetched).toBe(1);
    expect(cache.state).toBe('WARM');
  });

  it('shares one request between concurrent cold lookups', async () => {
    const cache = makeCache();
    const fetched = await requestsDuring(() =>
      Promise.all(Array.from({ length: 20 }, () => cache.getKey(signer.currentKid, 'RS256'))),
    );
    expect(fetched).toBe(1);
  });

  it('clamps max-age to [5 min, 24 h] and defaults to 1 h', async () => {
    const at = Date.parse(START);
    for (const [header, expected] of [
      ['max-age=60', 5 * MINUTE],
      ['public, max-age=999999', 24 * HOUR],
      ['max-age=1800', 30 * MINUTE],
      [null, HOUR],
      ['no-cache', HOUR],
    ] as const) {
      signer.setCacheControl(header);
      const cache = makeCache();
      await cache.getKey(signer.currentKid, 'RS256');
      expect({ header, refreshIn: cache.refreshAtMs - at }).toEqual({
        header,
        refreshIn: expected,
      });
    }
  });

  it('refreshes in the background once refreshAt passes', async () => {
    const cache = makeCache();
    await cache.getKey(signer.currentKid, 'RS256');
    clock.advance(HOUR);
    const before = signer.jwksRequests;
    await expect(cache.getKey(signer.currentKid, 'RS256')).resolves.toMatchObject({
      status: 'KEY',
    });
    await vi.waitFor(() => {
      expect(signer.jwksRequests).toBe(before + 1);
      expect(events.filter((e) => e.type === 'jwks.refreshed')).toHaveLength(2);
    });
    expect(cache.state).toBe('WARM');
    expect(cache.refreshAtMs).toBe(Date.parse(START) + 2 * HOUR);
  });

  it('serves the last good keys while stale and recovers when the JWKS is back (warm outage)', async () => {
    const cache = makeCache();
    await cache.getKey(signer.currentKid, 'RS256');
    signer.setJwksAvailable(false);
    clock.advance(HOUR);
    await expect(cache.getKey(signer.currentKid, 'RS256')).resolves.toMatchObject({
      status: 'KEY',
    });
    await vi.waitFor(() => {
      expect(cache.state).toBe('STALE');
    });
    expect(failures()).toEqual(['http_status']);
    expect(cache.refreshAtMs).toBe(Date.parse(START) + HOUR + MINUTE);

    clock.advance(30_000);
    expect(await requestsDuring(() => cache.getKey(signer.currentKid, 'RS256'))).toBe(0);

    signer.setJwksAvailable(true);
    clock.advance(30_000);
    await cache.getKey(signer.currentKid, 'RS256');
    await vi.waitFor(() => {
      expect(cache.state).toBe('WARM');
    });
  });

  it('discards keys 24 h after the last success and then fails closed', async () => {
    const cache = makeCache();
    await cache.getKey(signer.currentKid, 'RS256');
    signer.setJwksAvailable(false);
    clock.advance(24 * HOUR);
    await expect(cache.getKey(signer.currentKid, 'RS256')).resolves.toMatchObject({
      status: 'KEY',
    });
    clock.advance(1);
    await expect(cache.getKey(signer.currentKid, 'RS256')).resolves.toEqual({
      status: 'UNAVAILABLE',
    });
    expect(events.map((e) => e.type)).toContain('jwks.expired');
    expect(cache.state).toBe('COLD');
  });

  it('fails closed on a cold outage and throttles retries to one per second', async () => {
    const cache = makeCache();
    signer.setJwksAvailable(false);
    const first = await requestsDuring(async () => {
      await expect(cache.getKey(signer.currentKid, 'RS256')).resolves.toEqual({
        status: 'UNAVAILABLE',
      });
      await expect(cache.getKey(signer.currentKid, 'RS256')).resolves.toEqual({
        status: 'UNAVAILABLE',
      });
    });
    expect(first).toBe(1);
    signer.setJwksAvailable(true);
    clock.advance(1_000);
    await expect(cache.getKey(signer.currentKid, 'RS256')).resolves.toMatchObject({
      status: 'KEY',
    });
  });

  it('picks up a rotated key with one on-demand refresh after 30 s', async () => {
    const rotating = await FitSigner.start();
    try {
      const cache = makeCache({ url: rotating.jwksUrl });
      const oldKid = rotating.currentKid;
      await cache.getKey(oldKid, 'RS256');
      const newKid = await rotating.rotate();
      clock.advance(10_000);
      const before = rotating.jwksRequests;
      await expect(cache.getKey(newKid, 'RS256')).resolves.toEqual({ status: 'UNKNOWN' });
      expect(rotating.jwksRequests).toBe(before);
      clock.advance(20_000);
      await expect(cache.getKey(newKid, 'RS256')).resolves.toMatchObject({ status: 'KEY' });
      expect(rotating.jwksRequests).toBe(before + 1);
      await expect(cache.getKey(oldKid, 'RS256')).resolves.toMatchObject({ status: 'KEY' });
    } finally {
      await rotating.stop();
    }
  });

  it('limits an unknown-kid flood to one refresh per 30 s', async () => {
    const cache = makeCache();
    await cache.getKey(signer.currentKid, 'RS256');
    clock.advance(30_000);
    const fetched = await requestsDuring(async () => {
      for (let i = 0; i < 200; i += 1) {
        await expect(cache.getKey(`attacker-${String(i)}`, 'RS256')).resolves.toEqual({
          status: 'UNKNOWN',
        });
        clock.advance(100);
      }
    });
    expect(fetched).toBe(1);
  });

  it('keeps the previous keys when a refresh returns a duplicate kid', async () => {
    const cache = makeCache();
    await cache.getKey(signer.currentKid, 'RS256');
    signer.setJwksMode('duplicate-kid');
    clock.advance(HOUR);
    await cache.getKey(signer.currentKid, 'RS256');
    await vi.waitFor(() => {
      expect(cache.state).toBe('STALE');
    });
    expect(failures()).toEqual(['duplicate_kid']);
    await expect(cache.getKey(signer.currentKid, 'RS256')).resolves.toMatchObject({
      status: 'KEY',
    });
  });

  it('rejects oversized, malformed and slow responses', async () => {
    for (const [mode, reason] of [
      ['oversized', 'too_large'],
      ['invalid-json', 'invalid'],
      ['hang', 'timeout'],
    ] as const) {
      signer.setJwksMode(mode);
      const cache = makeCache();
      await expect(cache.getKey(signer.currentKid, 'RS256')).resolves.toEqual({
        status: 'UNAVAILABLE',
      });
      expect({ mode, failures: failures() }).toEqual({ mode, failures: [reason] });
    }
  });

  it('reports a network failure for an unreachable endpoint', async () => {
    const cache = makeCache({ url: new URL('http://127.0.0.1:9/.well-known/jwks.json') });
    await expect(cache.getKey('k', 'RS256')).resolves.toEqual({ status: 'UNAVAILABLE' });
    expect(failures()).toEqual(['network']);
  });

  it('treats a key published for another algorithm as unknown', async () => {
    const cache = makeCache();
    await expect(cache.getKey(signer.currentKid, 'RS512')).resolves.toEqual({
      status: 'UNKNOWN',
    });
  });

  it('prefetches once, then reports keys held without refetching', async () => {
    const cache = makeCache();
    signer.setJwksAvailable(false);
    await expect(cache.prefetch()).resolves.toBe(false);
    await expect(cache.prefetch()).resolves.toBe(false);
    expect(failures()).toHaveLength(1);
    signer.setJwksAvailable(true);
    clock.advance(1_000);
    await expect(cache.prefetch()).resolves.toBe(true);
    const fetched = await requestsDuring(() => cache.prefetch());
    expect(fetched).toBe(0);
    expect(cache.state).toBe('WARM');
  });

  it('requires https except for loopback URLs in tests', () => {
    const base = { clock: new FixedClock(START) };
    expect(() => new JwksCache({ ...base, url: new URL('http://example.com/jwks') })).toThrow(
      'https',
    );
    expect(
      () =>
        new JwksCache({
          ...base,
          url: new URL('http://example.com/jwks'),
          allowInsecureHttp: true,
        }),
    ).toThrow('https');
    expect(() => new JwksCache({ ...base, url: signer.jwksUrl })).toThrow('https');
    expect(
      () => new JwksCache({ ...base, url: new URL('https://example.com/jwks') }),
    ).not.toThrow();
  });
});

describe('JWKS parsing', () => {
  it('reads max-age from Cache-Control', () => {
    expect(parseMaxAgeMs('max-age=300')).toBe(300_000);
    expect(parseMaxAgeMs('public, max-age="600", must-revalidate')).toBe(600_000);
    expect(parseMaxAgeMs('s-maxage=10')).toBeNull();
    expect(parseMaxAgeMs(null)).toBeNull();
  });

  it('validates the key set', () => {
    const key = { kty: 'RSA', kid: 'a', n: 'x', e: 'AQAB' };
    expect([...parseKeySet({ keys: [key, { ...key, kid: 'b', use: 'enc' }] }).keys()]).toEqual([
      'a',
    ]);
    expect(() => parseKeySet({ keys: [key, key] })).toThrow('duplicate_kid');
    expect(() => parseKeySet({ keys: [{ ...key, d: 'secret' }] })).toThrow('invalid');
    expect(() => parseKeySet({ keys: [{ kty: 'oct', kid: 'h', k: 'secret' }] })).toThrow('invalid');
    expect(() => parseKeySet({ keys: [] })).toThrow('invalid');
    expect(() => parseKeySet({ keys: [{ kty: 'RSA' }] })).toThrow('invalid');
    expect(() => parseKeySet([])).toThrow('invalid');
    expect(() =>
      parseKeySet({ keys: Array.from({ length: 101 }, (_, i) => ({ ...key, kid: String(i) })) }),
    ).toThrow('invalid');
  });
});
