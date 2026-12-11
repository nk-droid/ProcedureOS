import { AsyncLocalStorage } from 'node:async_hooks';
import { formatInstant } from '@procedureos/contracts';
import type { Clock, Instant, TenantId, TrustedContext } from '@procedureos/contracts';
import { nowMs } from '../http/scheduler.js';
import type { GatewayMode } from '../policy/operation-class.js';

/**
 * Token handling for the Forge Remote transport (S15 design §5.4, S15-DR-018, S15-DR-059). Forge
 * delivers a user token, a system token or both with a remote invocation. They live in memory
 * only: for one request in `RequestTokenScope`, or leased to a tenant in `TokenLeaseStore` after an
 * `integrationKick`. Nothing here persists, logs or serializes a token value.
 */

/**
 * Lifetime of a Forge-delivered user or system token [VERIFY: SPK-01 Q06]: not observed yet, so no
 * expiry is assumed and only the design's lease cap bounds how long a token is used.
 */
export const FORGE_TOKEN_TTL_MS = Number.POSITIVE_INFINITY;

/** Design §5.4: a lease lasts at most 10 minutes from delivery… */
export const TOKEN_LEASE_MAX_MS = 10 * 60_000;
/** …and ends 60 s before the token expires, so calls already in flight can finish. */
export const TOKEN_LEASE_MARGIN_MS = 60_000;

const MAX_TOKEN_LENGTH = 8_192;
/** Same shape the kernel vault accepts; also keeps CR/LF out of the `Authorization` header. */
const TOKEN_SHAPE = /^[A-Za-z0-9._~+/=-]+$/;
const INSPECT = Symbol.for('nodejs.util.inspect.custom');
const REDACTED = 'ForgeToken [redacted]';

/** Values live here, so nothing on a `ForgeToken` (keys, JSON, inspection) can reveal them. */
const values = new WeakMap<ForgeToken, string>();

/** One bearer token with the instant after which no request may start with it. */
export class ForgeToken {
  /** Epoch ms; a lease's `leaseUntil`, or the token's expiry less the margin. */
  readonly usableUntilMs: number;

  private constructor(value: string, usableUntilMs: number) {
    values.set(this, value);
    this.usableUntilMs = usableUntilMs;
    Object.freeze(this);
  }

  /** `null` for a value that cannot be a token (empty, oversized, or not header-safe). */
  static of(value: string, usableUntilMs: number): ForgeToken | null {
    if (value.length === 0 || value.length > MAX_TOKEN_LENGTH || !TOKEN_SHAPE.test(value)) {
      return null;
    }
    return new ForgeToken(value, usableUntilMs);
  }

  usableAt(atMs: number): boolean {
    return atMs < this.usableUntilMs;
  }

  /** The `Authorization` header value. Only the transport calls this. */
  authorization(): string {
    return `Bearer ${values.get(this) ?? ''}`;
  }

  sameAs(other: ForgeToken): boolean {
    return values.get(this) === values.get(other);
  }

  toJSON(): string {
    return REDACTED;
  }

  toString(): string {
    return REDACTED;
  }

  [INSPECT](): string {
    return REDACTED;
  }
}

/** The result of looking up a token for one upstream request. */
export type TokenLookup =
  | { readonly kind: 'OK'; readonly token: ForgeToken }
  | { readonly kind: 'MISSING' }
  /** A token was present but is past its usable window. */
  | { readonly kind: 'EXPIRED' };

const MISSING: TokenLookup = Object.freeze({ kind: 'MISSING' });
const EXPIRED: TokenLookup = Object.freeze({ kind: 'EXPIRED' });

/** The tokens Forge delivered with one inbound request, as the kernel hands them over. */
export type RequestTokenSource = {
  /** `cloudId` of the verified FIT that carried the tokens; they are never used for another site. */
  readonly cloudId: string;
  /** When the request arrived, from the kernel Clock. */
  readonly receivedAt: Instant;
  /** Token expiry when the kernel knows it; otherwise `receivedAt + FORGE_TOKEN_TTL_MS`. */
  readonly expiresAt?: Instant;
  /** The value for a mode, read at send time; `null` when absent or already dropped. */
  read(as: GatewayMode): string | null;
};

/**
 * Request-scoped token storage (design §5.4). The kernel runs each dispatch inside `run`; the
 * transport then reads the tokens of the request it serves, and concurrent requests never see each
 * other's. The kernel drops the values when the response ends.
 */
export class RequestTokenScope {
  readonly #storage = new AsyncLocalStorage<RequestTokenSource>();

  run<T>(source: RequestTokenSource, fn: () => T): T {
    return this.#storage.run(source, fn);
  }

  current(): RequestTokenSource | undefined {
    return this.#storage.getStore();
  }
}

/** `leaseUntil = min(tokenExp, receivedAt + 10 min) − 60 s` (design §5.4), in epoch ms. */
export function leaseUntilMs(receivedAtMs: number, tokenExpiresAtMs: number): number {
  return Math.min(tokenExpiresAtMs, receivedAtMs + TOKEN_LEASE_MAX_MS) - TOKEN_LEASE_MARGIN_MS;
}

export type TokenLeaseGrant = {
  readonly tenantId: TenantId;
  readonly cloudId: string;
  /** The system token delivered with the kick. */
  readonly value: string;
  readonly receivedAt: Instant;
  /** Token expiry when known; otherwise `receivedAt + FORGE_TOKEN_TTL_MS`. */
  readonly tokenExpiresAt?: Instant;
};

export type TokenLease = {
  readonly tenantId: TenantId;
  readonly cloudId: string;
  readonly leaseUntil: Instant;
};

type LeaseEntry = { readonly cloudId: string; readonly token: ForgeToken };

/**
 * Per-tenant system-token leases for kicks (design §5.4, S15-DR-059). API-role memory only: never
 * persisted or shared across processes, and cleared on shutdown. The lease-bound dispatcher drains
 * a tenant's due APP-mode jobs while its `leaseUntil` is in the future.
 */
export class TokenLeaseStore {
  readonly #clock: Clock;
  readonly #leases = new Map<TenantId, LeaseEntry>();

  constructor(clock: Clock) {
    this.#clock = clock;
  }

  /**
   * Leases a delivered system token to a tenant. An existing lease that runs longer is kept. Returns
   * the tenant's lease, or `null` when the token is unusable or its lease would already be over.
   */
  grant(input: TokenLeaseGrant): TokenLease | null {
    const now = nowMs(this.#clock);
    this.#sweep(now);
    const receivedAtMs = Date.parse(input.receivedAt);
    const expiresAtMs =
      input.tokenExpiresAt === undefined
        ? receivedAtMs + FORGE_TOKEN_TTL_MS
        : Date.parse(input.tokenExpiresAt);
    const until = leaseUntilMs(receivedAtMs, expiresAtMs);
    if (!Number.isFinite(until) || until <= now) return null;
    const token = ForgeToken.of(input.value, until);
    if (token === null) return null;
    const held = this.#leases.get(input.tenantId);
    const entry: LeaseEntry =
      held?.cloudId === input.cloudId && held.token.usableUntilMs >= until
        ? held
        : { cloudId: input.cloudId, token };
    this.#leases.set(input.tenantId, entry);
    return {
      tenantId: input.tenantId,
      cloudId: entry.cloudId,
      leaseUntil: formatInstant(new Date(entry.token.usableUntilMs)),
    };
  }

  /** The tenant's leased token for `cloudId`. An expired lease is dropped. */
  lookup(tenantId: TenantId, cloudId: string): TokenLookup {
    const entry = this.#leases.get(tenantId);
    if (entry?.cloudId !== cloudId) return MISSING;
    if (!entry.token.usableAt(nowMs(this.#clock))) {
      this.#leases.delete(tenantId);
      return EXPIRED;
    }
    return { kind: 'OK', token: entry.token };
  }

  /** When the tenant's lease ends, or `null` without a live lease. */
  leaseUntil(tenantId: TenantId): Instant | null {
    const entry = this.#leases.get(tenantId);
    if (entry?.token.usableAt(nowMs(this.#clock)) !== true) return null;
    return formatInstant(new Date(entry.token.usableUntilMs));
  }

  revoke(tenantId: TenantId): void {
    this.#leases.delete(tenantId);
  }

  /** Drops every lease; called on shutdown. */
  clear(): void {
    this.#leases.clear();
  }

  get size(): number {
    return this.#leases.size;
  }

  #sweep(now: number): void {
    for (const [tenantId, entry] of this.#leases) {
      if (!entry.token.usableAt(now)) this.#leases.delete(tenantId);
    }
  }
}

/** Where the transport gets the token for one request. */
export type TokenProvider = {
  /**
   * A USER call reads only the request's user token: never a lease and never the system token
   * (E-01). An APP call prefers the request's system token, then the tenant's lease.
   */
  acquire(as: GatewayMode, ctx: TrustedContext): TokenLookup;
};

export type ForgeTokenProvider = TokenProvider & {
  /** On `integrationKick`: leases the request's system token to `ctx.tenantId` (design §5.4). */
  leaseSystemToken(ctx: TrustedContext): TokenLease | null;
};

export type TokenProviderOptions = {
  readonly scope: RequestTokenScope;
  readonly leases: TokenLeaseStore;
  readonly clock: Clock;
};

export function createTokenProvider(options: TokenProviderOptions): ForgeTokenProvider {
  const { scope, leases, clock } = options;

  /** The current request's source, if it was delivered for the call's site. */
  const sourceFor = (ctx: TrustedContext): RequestTokenSource | undefined => {
    const source = scope.current();
    return source?.cloudId === ctx.cloudId ? source : undefined;
  };

  const fromScope = (as: GatewayMode, ctx: TrustedContext): TokenLookup => {
    const source = sourceFor(ctx);
    const value = source?.read(as) ?? null;
    if (source === undefined || value === null) return MISSING;
    const expiresAtMs =
      source.expiresAt === undefined
        ? Date.parse(source.receivedAt) + FORGE_TOKEN_TTL_MS
        : Date.parse(source.expiresAt);
    if (Number.isNaN(expiresAtMs)) return MISSING;
    const token = ForgeToken.of(value, expiresAtMs - TOKEN_LEASE_MARGIN_MS);
    if (token === null) return MISSING;
    return token.usableAt(nowMs(clock)) ? { kind: 'OK', token } : EXPIRED;
  };

  return {
    acquire(as, ctx) {
      const scoped = fromScope(as, ctx);
      if (as === 'USER' || scoped.kind === 'OK') return scoped;
      const leased = leases.lookup(ctx.tenantId, ctx.cloudId);
      if (leased.kind === 'OK') return leased;
      return scoped.kind === 'EXPIRED' || leased.kind === 'EXPIRED' ? EXPIRED : MISSING;
    },

    leaseSystemToken(ctx) {
      const source = sourceFor(ctx);
      const value = source?.read('APP') ?? null;
      if (source === undefined || value === null) return null;
      return leases.grant({
        tenantId: ctx.tenantId,
        cloudId: ctx.cloudId,
        value,
        receivedAt: source.receivedAt,
        ...(source.expiresAt === undefined ? {} : { tokenExpiresAt: source.expiresAt }),
      });
    },
  };
}
