import { importJWK } from 'jose';
import type { CryptoKey, JWK } from 'jose';
import type { Clock } from '@procedureos/contracts';

/** Result of a key lookup. `UNAVAILABLE` means no key set can be trusted: never accept. */
export type JwksLookup =
  | { readonly status: 'KEY'; readonly key: CryptoKey }
  | { readonly status: 'UNKNOWN' }
  | { readonly status: 'UNAVAILABLE' };

/** Where the FIT verifier gets signing keys. */
export interface FitKeySource {
  getKey(kid: string, alg: string): Promise<JwksLookup>;
}

/** `EXPIRED` from the design behaves exactly like `COLD` (keys discarded), so it is reported as `COLD`. */
export type JwksCacheState = 'COLD' | 'WARM' | 'STALE';

export type JwksRefreshTrigger = 'cold' | 'scheduled' | 'unknown_kid';

export type JwksFailureReason =
  'timeout' | 'network' | 'http_status' | 'too_large' | 'invalid' | 'duplicate_kid';

export type JwksCacheEvent =
  | { readonly type: 'jwks.refreshed'; readonly trigger: JwksRefreshTrigger; readonly keys: number }
  | {
      readonly type: 'jwks.refresh_failed';
      readonly trigger: JwksRefreshTrigger;
      readonly reason: JwksFailureReason;
    }
  | { readonly type: 'jwks.expired' };

export type JwksCacheOptions = {
  url: URL;
  clock: Clock;
  /** Whole fetch, body included (design §5.1: 2 s). */
  timeoutMs?: number;
  /** Response size cap (64 KiB). */
  maxBytes?: number;
  /** At most one refresh for unknown `kid`s per interval (30 s). */
  unknownKidIntervalMs?: number;
  /** Keys older than this since the last successful fetch are discarded (24 h). */
  staleLimitMs?: number;
  /** `Cache-Control: max-age` is clamped to [min, max] (5 min, 24 h). */
  minRefreshMs?: number;
  maxRefreshMs?: number;
  /** Refresh interval when the response has no `max-age` (1 h). */
  defaultMaxAgeMs?: number;
  /** Retry interval after a failed background refresh (60 s). */
  retryAfterFailureMs?: number;
  /** While no key set is held, a failed fetch is not retried for this long (1 s). */
  coldRetryMs?: number;
  /** Loopback `http:` URLs for tests; production requires `https:`. */
  allowInsecureHttp?: boolean;
  fetch?: typeof fetch;
  onEvent?: (event: JwksCacheEvent) => void;
};

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const MAX_KEYS = 100;

class JwksFetchError extends Error {
  constructor(readonly reason: JwksFailureReason) {
    super(reason);
    this.name = 'JwksFetchError';
  }
}

type KeySet = {
  readonly jwks: ReadonlyMap<string, JWK>;
  readonly imported: Map<string, Promise<CryptoKey | null>>;
};

const isRecord = (v: unknown): v is Record<string, unknown> =>
  typeof v === 'object' && v !== null && !Array.isArray(v);

/** `max-age` in ms, or `null` when the header has none. */
export function parseMaxAgeMs(cacheControl: string | null): number | null {
  if (cacheControl === null) return null;
  const match = /(?:^|,)\s*max-age\s*=\s*"?(\d{1,10})"?\s*(?:,|$)/i.exec(cacheControl);
  return match?.[1] === undefined ? null : Number(match[1]) * 1000;
}

/** Validates a JWKS document; a duplicate `kid` rejects the whole set. */
export function parseKeySet(body: unknown): ReadonlyMap<string, JWK> {
  if (!isRecord(body) || !Array.isArray(body['keys'])) throw new JwksFetchError('invalid');
  const keys: unknown[] = body['keys'];
  if (keys.length > MAX_KEYS) throw new JwksFetchError('invalid');
  const result = new Map<string, JWK>();
  for (const key of keys) {
    if (!isRecord(key)) throw new JwksFetchError('invalid');
    const { kid, kty, use } = key;
    if (typeof kid !== 'string' || kid === '' || typeof kty !== 'string') {
      throw new JwksFetchError('invalid');
    }
    // Private key material in a public key set means the source is broken; trust none of it.
    if ('d' in key || 'k' in key) throw new JwksFetchError('invalid');
    if (result.has(kid)) throw new JwksFetchError('duplicate_kid');
    if (use !== undefined && use !== 'sig') continue;
    result.set(kid, key);
  }
  if (result.size === 0) throw new JwksFetchError('invalid');
  return result;
}

async function readCapped(response: Response, maxBytes: number): Promise<string> {
  const declared = Number(response.headers.get('content-length') ?? Number.NaN);
  if (Number.isFinite(declared) && declared > maxBytes) {
    await response.body?.cancel();
    throw new JwksFetchError('too_large');
  }
  if (response.body === null) return '';
  const reader: ReadableStreamDefaultReader<Uint8Array> = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.byteLength;
    if (total > maxBytes) {
      await reader.cancel();
      throw new JwksFetchError('too_large');
    }
    chunks.push(value);
  }
  return Buffer.concat(chunks).toString('utf8');
}

function failureReason(error: unknown): JwksFailureReason {
  if (error instanceof JwksFetchError) return error.reason;
  if (error instanceof Error && (error.name === 'TimeoutError' || error.name === 'AbortError')) {
    return 'timeout';
  }
  if (error instanceof SyntaxError) return 'invalid';
  return 'network';
}

/**
 * Forge JWKS cache (S02 design §5.1, S02-DR-003). States:
 * - `COLD` (no keys): fetch on demand; failure → `UNAVAILABLE` (503), never acceptance.
 * - `WARM`: serve keys; at `refreshAt` refresh in the background; failure → `STALE`.
 * - `STALE`: keep serving the last good keys for up to 24 h after the last success, retrying
 *   every 60 s; after 24 h the keys are discarded and the cache is `COLD` again.
 * Unknown `kid`s trigger at most one refresh per 30 s, counted from the last fetch of any kind,
 * so a flood of random `kid`s costs one request per interval. Concurrent refreshes share one
 * request.
 */
export class JwksCache implements FitKeySource {
  readonly #url: URL;
  readonly #clock: Clock;
  readonly #fetch: typeof fetch;
  readonly #timeoutMs: number;
  readonly #maxBytes: number;
  readonly #unknownKidIntervalMs: number;
  readonly #staleLimitMs: number;
  readonly #minRefreshMs: number;
  readonly #maxRefreshMs: number;
  readonly #defaultMaxAgeMs: number;
  readonly #retryAfterFailureMs: number;
  readonly #coldRetryMs: number;
  readonly #onEvent: (event: JwksCacheEvent) => void;

  #keys: KeySet | null = null;
  #lastSuccessMs = 0;
  #refreshAtMs = 0;
  #lastFetchMs: number | null = null;
  #lastColdFailureMs: number | null = null;
  #failedSinceSuccess = false;
  #inflight: Promise<boolean> | null = null;

  constructor(options: JwksCacheOptions) {
    const insecureOk =
      options.allowInsecureHttp === true &&
      options.url.protocol === 'http:' &&
      ['127.0.0.1', 'localhost', '[::1]'].includes(options.url.hostname);
    if (options.url.protocol !== 'https:' && !insecureOk) {
      throw new TypeError('JWKS URL must use https');
    }
    this.#url = options.url;
    this.#clock = options.clock;
    this.#fetch = options.fetch ?? globalThis.fetch;
    this.#timeoutMs = options.timeoutMs ?? 2_000;
    this.#maxBytes = options.maxBytes ?? 64 * 1024;
    this.#unknownKidIntervalMs = options.unknownKidIntervalMs ?? 30_000;
    this.#staleLimitMs = options.staleLimitMs ?? 24 * HOUR;
    this.#minRefreshMs = options.minRefreshMs ?? 5 * MINUTE;
    this.#maxRefreshMs = options.maxRefreshMs ?? 24 * HOUR;
    this.#defaultMaxAgeMs = options.defaultMaxAgeMs ?? HOUR;
    this.#retryAfterFailureMs = options.retryAfterFailureMs ?? MINUTE;
    this.#coldRetryMs = options.coldRetryMs ?? 1_000;
    this.#onEvent = options.onEvent ?? (() => undefined);
  }

  get state(): JwksCacheState {
    if (this.#keys === null) return 'COLD';
    return this.#failedSinceSuccess ? 'STALE' : 'WARM';
  }

  /** Next scheduled refresh (epoch ms); 0 while `COLD`. */
  get refreshAtMs(): number {
    return this.#keys === null ? 0 : this.#refreshAtMs;
  }

  /**
   * Loads a key set if none is held (startup, readiness). `true` once keys are held; never
   * refetches a held set and respects the cold retry throttle.
   */
  async prefetch(): Promise<boolean> {
    const now = this.#nowMs();
    this.#expireIfTooOld(now);
    if (this.#current() !== null) return true;
    if (this.#lastColdFailureMs !== null && now - this.#lastColdFailureMs < this.#coldRetryMs) {
      return false;
    }
    return this.#refresh('cold');
  }

  async getKey(kid: string, alg: string): Promise<JwksLookup> {
    const now = this.#nowMs();
    this.#expireIfTooOld(now);

    if (this.#keys === null) {
      if (this.#lastColdFailureMs !== null && now - this.#lastColdFailureMs < this.#coldRetryMs) {
        return { status: 'UNAVAILABLE' };
      }
      await this.#refresh('cold');
    } else if (now >= this.#refreshAtMs) {
      void this.#refresh('scheduled');
    }

    let keys = this.#current();
    if (keys === null) return { status: 'UNAVAILABLE' };
    if (!keys.jwks.has(kid)) {
      if (this.#lastFetchMs === null || now - this.#lastFetchMs >= this.#unknownKidIntervalMs) {
        await this.#refresh('unknown_kid');
        keys = this.#current();
        if (keys === null) return { status: 'UNAVAILABLE' };
      }
      if (!keys.jwks.has(kid)) return { status: 'UNKNOWN' };
    }

    const key = await this.#import(keys, kid, alg);
    return key === null ? { status: 'UNKNOWN' } : { status: 'KEY', key };
  }

  /** Read through a method: the key set can change while a lookup awaits a refresh. */
  #current(): KeySet | null {
    return this.#keys;
  }

  #nowMs(): number {
    return Date.parse(this.#clock.now());
  }

  #expireIfTooOld(now: number): void {
    if (this.#keys !== null && now - this.#lastSuccessMs > this.#staleLimitMs) {
      this.#keys = null;
      this.#failedSinceSuccess = false;
      this.#onEvent({ type: 'jwks.expired' });
    }
  }

  #import(keys: KeySet, kid: string, alg: string): Promise<CryptoKey | null> {
    const cacheKey = `${kid}\u0000${alg}`;
    let pending = keys.imported.get(cacheKey);
    if (pending === undefined) {
      const jwk = keys.jwks.get(kid);
      pending =
        jwk === undefined || (jwk.alg !== undefined && jwk.alg !== alg)
          ? Promise.resolve(null)
          : importJWK(jwk, alg).then(
              (key) => (key instanceof Uint8Array ? null : key),
              () => null,
            );
      keys.imported.set(cacheKey, pending);
    }
    return pending;
  }

  #refresh(trigger: JwksRefreshTrigger): Promise<boolean> {
    if (this.#inflight !== null) return this.#inflight;
    this.#lastFetchMs = this.#nowMs();
    this.#inflight = this.#doRefresh(trigger).finally(() => {
      this.#inflight = null;
    });
    return this.#inflight;
  }

  async #doRefresh(trigger: JwksRefreshTrigger): Promise<boolean> {
    try {
      const response = await this.#fetch(this.#url, {
        signal: AbortSignal.timeout(this.#timeoutMs),
        redirect: 'error',
        headers: { accept: 'application/json' },
      });
      if (!response.ok) {
        await response.body?.cancel();
        throw new JwksFetchError('http_status');
      }
      const text = await readCapped(response, this.#maxBytes);
      const jwks = parseKeySet(JSON.parse(text) as unknown);
      const maxAge = parseMaxAgeMs(response.headers.get('cache-control')) ?? this.#defaultMaxAgeMs;
      const now = this.#nowMs();
      this.#keys = { jwks, imported: new Map() };
      this.#lastSuccessMs = now;
      this.#refreshAtMs = now + Math.min(this.#maxRefreshMs, Math.max(this.#minRefreshMs, maxAge));
      this.#failedSinceSuccess = false;
      this.#lastColdFailureMs = null;
      this.#onEvent({ type: 'jwks.refreshed', trigger, keys: jwks.size });
      return true;
    } catch (error) {
      const now = this.#nowMs();
      if (this.#keys === null) {
        this.#lastColdFailureMs = now;
      } else {
        this.#failedSinceSuccess = true;
        this.#refreshAtMs = now + this.#retryAfterFailureMs;
      }
      this.#onEvent({ type: 'jwks.refresh_failed', trigger, reason: failureReason(error) });
      return false;
    }
  }
}
