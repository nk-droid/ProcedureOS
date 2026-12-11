import { inspect } from 'node:util';
import { describe, expect, it } from 'vitest';
import type { Instant } from '@procedureos/contracts';
import { OTHER_TENANT, PRINCIPALS, TENANT, contextFor } from '../../test/support/context.js';
import { ManualTime } from '../../test/support/manual-time.js';
import type { GatewayMode } from '../policy/operation-class.js';
import {
  ForgeToken,
  RequestTokenScope,
  TOKEN_LEASE_MARGIN_MS,
  TOKEN_LEASE_MAX_MS,
  TokenLeaseStore,
  createTokenProvider,
  leaseUntilMs,
} from './token-provider.js';
import type { RequestTokenSource, TokenLeaseGrant, TokenLookup } from './token-provider.js';

const USER_TOKEN = 'user-token-canary-Ab12';
const SYSTEM_TOKEN = 'system-token-canary-Cd34';
const LEASED_TOKEN = 'leased-token-canary-Ef56';
const START = '2026-12-10T12:00:00.000Z' as Instant;
const START_MS = Date.parse(START);
const MINUTE = 60_000;

const at = (ms: number): Instant => new Date(ms).toISOString() as Instant;

/** A request source like the kernel builds from its token vault. */
function source(
  tokens: Partial<Record<GatewayMode, string>>,
  overrides: Partial<Omit<RequestTokenSource, 'read'>> = {},
): RequestTokenSource & { drop(): void } {
  const held = new Map(Object.entries(tokens));
  return {
    cloudId: 'cloud-1',
    receivedAt: START,
    ...overrides,
    read: (as) => held.get(as) ?? null,
    drop: () => {
      held.clear();
    },
  };
}

const authorizationOf = (lookup: TokenLookup): string | null =>
  lookup.kind === 'OK' ? lookup.token.authorization() : null;

describe('ForgeToken (S15-DR-018)', () => {
  it('reveals its value only as an Authorization header value', () => {
    const token = ForgeToken.of(USER_TOKEN, Number.POSITIVE_INFINITY);
    expect(token?.authorization()).toBe(`Bearer ${USER_TOKEN}`);
  });

  it('never shows the value through keys, JSON, string conversion or inspection', () => {
    const token = ForgeToken.of(USER_TOKEN, START_MS);
    if (token === null) throw new Error('expected a token');
    expect(Object.keys(token)).toEqual(['usableUntilMs']);
    expect(JSON.stringify({ token })).toBe('{"token":"ForgeToken [redacted]"}');
    expect(String(token)).toBe('ForgeToken [redacted]');
    expect(inspect({ nested: token }, { showHidden: true, depth: 10 })).not.toContain(USER_TOKEN);
  });

  it('refuses values that are empty, oversized or not header-safe', () => {
    for (const value of ['', 'has space', 'line\r\nx-injected: 1', 'x'.repeat(8_193), 'é']) {
      expect(ForgeToken.of(value, START_MS)).toBeNull();
    }
    expect(ForgeToken.of('a.b-c_d~e+f/g=', START_MS)).not.toBeNull();
  });

  it('compares by value and is usable strictly before its cut-off', () => {
    const a = ForgeToken.of(USER_TOKEN, START_MS);
    const b = ForgeToken.of(USER_TOKEN, START_MS + 1);
    const c = ForgeToken.of(SYSTEM_TOKEN, START_MS);
    if (a === null || b === null || c === null) throw new Error('expected tokens');
    expect(a.sameAs(b)).toBe(true);
    expect(a.sameAs(c)).toBe(false);
    expect(a.usableAt(START_MS - 1)).toBe(true);
    expect(a.usableAt(START_MS)).toBe(false);
  });
});

describe('RequestTokenScope (design §5.4)', () => {
  it('exposes a source only inside run, including its async continuations', async () => {
    const scope = new RequestTokenScope();
    const tokens = source({ USER: USER_TOKEN });
    expect(scope.current()).toBeUndefined();
    await scope.run(tokens, async () => {
      await new Promise((resolve) => setImmediate(resolve));
      expect(scope.current()).toBe(tokens);
    });
    expect(scope.current()).toBeUndefined();
  });

  it('keeps concurrent requests apart', async () => {
    const scope = new RequestTokenScope();
    const seen: (string | null)[] = [];
    const request = (value: string, delayMs: number) =>
      scope.run(source({ USER: value }), async () => {
        await new Promise((resolve) => setTimeout(resolve, delayMs));
        seen.push(scope.current()?.read('USER') ?? null);
      });
    await Promise.all([request('first-token', 5), request('second-token', 1)]);
    expect(seen).toEqual(['second-token', 'first-token']);
  });
});

describe('TokenLeaseStore (design §5.4, S15-DR-059)', () => {
  const grant = (store: TokenLeaseStore, overrides: Partial<TokenLeaseGrant> = {}) =>
    store.grant({
      tenantId: TENANT,
      cloudId: 'cloud-1',
      value: SYSTEM_TOKEN,
      receivedAt: START,
      ...overrides,
    });

  it('computes leaseUntil = min(tokenExp, receivedAt + 10 min) − 60 s', () => {
    expect(leaseUntilMs(START_MS, START_MS + 60 * MINUTE)).toBe(START_MS + 9 * MINUTE);
    expect(leaseUntilMs(START_MS, START_MS + 5 * MINUTE)).toBe(START_MS + 4 * MINUTE);
    expect(leaseUntilMs(START_MS, Number.POSITIVE_INFINITY)).toBe(
      START_MS + TOKEN_LEASE_MAX_MS - TOKEN_LEASE_MARGIN_MS,
    );
  });

  it('leases a token to its tenant until leaseUntil, then drops it', async () => {
    const time = new ManualTime(START);
    const store = new TokenLeaseStore(time);
    const lease = grant(store, { tokenExpiresAt: at(START_MS + 5 * MINUTE) });
    expect(lease).toEqual({
      tenantId: TENANT,
      cloudId: 'cloud-1',
      leaseUntil: at(START_MS + 4 * MINUTE),
    });
    expect(authorizationOf(store.lookup(TENANT, 'cloud-1'))).toBe(`Bearer ${SYSTEM_TOKEN}`);
    expect(store.leaseUntil(TENANT)).toBe(at(START_MS + 4 * MINUTE));

    await time.advance(4 * MINUTE);
    expect(store.leaseUntil(TENANT)).toBeNull();
    expect(store.lookup(TENANT, 'cloud-1')).toEqual({ kind: 'EXPIRED' });
    expect(store.lookup(TENANT, 'cloud-1')).toEqual({ kind: 'MISSING' });
    expect(store.size).toBe(0);
  });

  it('caps an unknown token lifetime at the 10-minute lease', () => {
    const store = new TokenLeaseStore(new ManualTime(START));
    expect(grant(store)?.leaseUntil).toBe(at(START_MS + 9 * MINUTE));
  });

  it('refuses a token whose lease would already be over, or that is malformed', () => {
    const store = new TokenLeaseStore(new ManualTime(at(START_MS + 9 * MINUTE)));
    expect(grant(store)).toBeNull();
    const fresh = new TokenLeaseStore(new ManualTime(START));
    expect(grant(fresh, { value: 'not a token' })).toBeNull();
    expect(grant(fresh, { receivedAt: 'garbage' as Instant })).toBeNull();
    expect(fresh.size).toBe(0);
  });

  it('keeps leases per tenant and per site', () => {
    const store = new TokenLeaseStore(new ManualTime(START));
    grant(store);
    expect(store.lookup(OTHER_TENANT, 'cloud-1')).toEqual({ kind: 'MISSING' });
    expect(store.lookup(TENANT, 'cloud-2')).toEqual({ kind: 'MISSING' });
  });

  it('keeps the longer lease when kicks overlap', async () => {
    const time = new ManualTime(START);
    const store = new TokenLeaseStore(time);
    grant(store);
    await time.advance(2 * MINUTE);
    const later = grant(store, { value: LEASED_TOKEN, receivedAt: time.now() });
    expect(later?.leaseUntil).toBe(at(START_MS + 11 * MINUTE));
    expect(authorizationOf(store.lookup(TENANT, 'cloud-1'))).toBe(`Bearer ${LEASED_TOKEN}`);
    const stale = grant(store, { value: SYSTEM_TOKEN, receivedAt: START });
    expect(stale?.leaseUntil).toBe(at(START_MS + 11 * MINUTE));
    expect(authorizationOf(store.lookup(TENANT, 'cloud-1'))).toBe(`Bearer ${LEASED_TOKEN}`);
  });

  it('revokes, clears and never shows a token', () => {
    const store = new TokenLeaseStore(new ManualTime(START));
    grant(store);
    grant(store, { tenantId: OTHER_TENANT });
    expect(JSON.stringify({ store })).not.toContain(SYSTEM_TOKEN);
    expect(inspect(store, { showHidden: true, depth: 10 })).not.toContain(SYSTEM_TOKEN);
    store.revoke(TENANT);
    expect(store.lookup(TENANT, 'cloud-1')).toEqual({ kind: 'MISSING' });
    expect(store.size).toBe(1);
    store.clear();
    expect(store.size).toBe(0);
  });
});

describe('createTokenProvider (design §5.4, E-01)', () => {
  function setup(now: Instant = START) {
    const time = new ManualTime(now);
    const scope = new RequestTokenScope();
    const leases = new TokenLeaseStore(time);
    const provider = createTokenProvider({ scope, leases, clock: time });
    return { time, scope, leases, provider };
  }
  const userCtx = contextFor(PRINCIPALS.USER);
  const jobCtx = contextFor(PRINCIPALS.SYSTEM_JOB);

  it('gives a USER call the request user token and nothing else', () => {
    const { scope, leases, provider } = setup();
    leases.grant({ tenantId: TENANT, cloudId: 'cloud-1', value: LEASED_TOKEN, receivedAt: START });
    const both = source({ USER: USER_TOKEN, APP: SYSTEM_TOKEN });
    expect(scope.run(both, () => authorizationOf(provider.acquire('USER', userCtx)))).toBe(
      `Bearer ${USER_TOKEN}`,
    );
    // No user token: never the system token and never a lease (E-01).
    const appOnly = source({ APP: SYSTEM_TOKEN });
    expect(scope.run(appOnly, () => provider.acquire('USER', userCtx))).toEqual({
      kind: 'MISSING',
    });
    expect(provider.acquire('USER', userCtx)).toEqual({ kind: 'MISSING' });
  });

  it('uses tokens only for the site whose FIT delivered them', () => {
    const { scope, provider } = setup();
    const elsewhere = source({ USER: USER_TOKEN, APP: SYSTEM_TOKEN }, { cloudId: 'cloud-2' });
    expect(scope.run(elsewhere, () => provider.acquire('USER', userCtx))).toEqual({
      kind: 'MISSING',
    });
    expect(scope.run(elsewhere, () => provider.acquire('APP', jobCtx))).toEqual({
      kind: 'MISSING',
    });
  });

  it('gives an APP call the request system token, then the tenant lease', () => {
    const { scope, leases, provider } = setup();
    leases.grant({ tenantId: TENANT, cloudId: 'cloud-1', value: LEASED_TOKEN, receivedAt: START });
    const request = source({ APP: SYSTEM_TOKEN });
    scope.run(request, () => {
      expect(authorizationOf(provider.acquire('APP', jobCtx))).toBe(`Bearer ${SYSTEM_TOKEN}`);
      request.drop();
      expect(authorizationOf(provider.acquire('APP', jobCtx))).toBe(`Bearer ${LEASED_TOKEN}`);
    });
    expect(authorizationOf(provider.acquire('APP', jobCtx))).toBe(`Bearer ${LEASED_TOKEN}`);
    leases.clear();
    expect(provider.acquire('APP', jobCtx)).toEqual({ kind: 'MISSING' });
  });

  it('reports a request token past its known expiry as expired', async () => {
    const { time, scope, provider } = setup();
    const request = source({ USER: USER_TOKEN }, { expiresAt: at(START_MS + 2 * MINUTE) });
    expect(scope.run(request, () => provider.acquire('USER', userCtx).kind)).toBe('OK');
    await time.advance(MINUTE);
    expect(scope.run(request, () => provider.acquire('USER', userCtx))).toEqual({
      kind: 'EXPIRED',
    });
    expect(scope.run(request, () => provider.acquire('APP', jobCtx))).toEqual({ kind: 'MISSING' });
  });

  it('leases the request system token to the tenant on a kick', () => {
    const { scope, leases, provider } = setup();
    expect(provider.leaseSystemToken(jobCtx)).toBeNull();
    expect(
      scope.run(source({ USER: USER_TOKEN }), () => provider.leaseSystemToken(jobCtx)),
    ).toBeNull();
    const lease = scope.run(source({ APP: SYSTEM_TOKEN }), () => provider.leaseSystemToken(jobCtx));
    expect(lease).toEqual({
      tenantId: TENANT,
      cloudId: 'cloud-1',
      leaseUntil: at(START_MS + 9 * MINUTE),
    });
    expect(authorizationOf(leases.lookup(TENANT, 'cloud-1'))).toBe(`Bearer ${SYSTEM_TOKEN}`);
    expect(authorizationOf(provider.acquire('APP', jobCtx))).toBe(`Bearer ${SYSTEM_TOKEN}`);
  });
});
