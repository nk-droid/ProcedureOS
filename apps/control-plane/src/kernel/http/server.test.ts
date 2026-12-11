import { Writable } from 'node:stream';
import type { TenantId } from '@procedureos/contracts';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { FlagRegistry, Secret } from '@procedureos/kernel';
import {
  FIT_TEST,
  FakeAuthorizationService,
  FakeFlagReader,
  FakeTenantResolver,
  FitSigner,
  FixedClock,
} from '@procedureos/kernel/testing';
import { composeQueries } from '../../composition/queries.js';
import { ContextBuilder } from '../fit/context-builder.js';
import { JwksCache } from '../fit/jwks-cache.js';
import { S01_SURFACES, SurfaceRegistry } from '../fit/surface-registry.js';
import { createFitVerifier } from '../fit/verify-fit.js';
import { createLogger, telemetryPseudonyms } from '../logging.js';
import { NO_ROUTES } from './dispatch.js';
import type { RouteDispatcher } from './dispatch.js';
import { DEFAULT_HTTP_LIMITS, buildServer } from './server.js';
import type { KernelServer } from './server.js';

const fixedClock = new FixedClock('2026-12-10T12:00:00.000Z');
const pseudonymize = telemetryPseudonyms(new Secret(new Uint8Array(32).fill(7)));
const BUILD_SHA = 'abc1234'.padEnd(40, '0');
const INFO = { version: '0.0.0-dev', buildSha: BUILD_SHA, environment: 'development' } as const;
const TENANT = 'tnt_01JF0000000000000000000000' as TenantId;
const INSTALLATION = {
  cloudId: FIT_TEST.cloudId,
  environmentId: FIT_TEST.environmentId,
  installationId: FIT_TEST.installationId,
};
const tenants = new FakeTenantResolver().bind(INSTALLATION, TENANT);

let signer: FitSigner;
let app: KernelServer;
let jwksDownApp: KernelServer;
const logLines: string[] = [];

const sink = new Writable({
  write(chunk: Buffer, _enc, cb) {
    logLines.push(chunk.toString('utf8'));
    cb();
  },
});

const lag = { value: 0, lagMs: () => lag.value };
const invariants: string[] = [];
const ignoredFields: string[] = [];

/** The composed query bus; `getSystemStatus` opens no transaction and writes no audit. */
const QUERIES = composeQueries({
  info: INFO,
  db: {
    withReadTx: () => Promise.reject(new Error('no database in this test')),
    withTenantTx: () => Promise.reject(new Error('no database in this test')),
  },
  flags: new FakeFlagReader(),
  flagDefinitions: new FlagRegistry().seal(),
  authz: new FakeAuthorizationService(),
  capabilities: {
    getMyCapabilities: () => Promise.reject(new Error('no capabilities in this test')),
  },
  roleMappings: {
    previewRoleMapping: () => Promise.reject(new Error('no role mappings in this test')),
  },
  audit: { append: () => Promise.reject(new Error('no database in this test')) },
  cursorKeys: new Secret([{ kid: 'k1', key: new Uint8Array(32).fill(3) }]),
  clock: fixedClock,
  onInvariant: (invariant) => invariants.push(invariant),
  onIdentityFieldsIgnored: (fields) => ignoredFields.push(...fields),
}).dispatcher;

/** Answers after `delayMs` unless the deadline aborts first. */
const slowQueries: RouteDispatcher = {
  describe: (name) => (name === 'slow' ? { tenantBinding: 'OPTIONAL' } : undefined),
  dispatch: ({ signal }) =>
    new Promise((resolve) => {
      const timer = setTimeout(() => {
        resolve({ status: 200, body: { ok: true } });
      }, 1_000);
      signal.addEventListener('abort', () => {
        clearTimeout(timer);
        resolve({ status: 200, body: { ok: true, late: true } });
      });
    }),
};

function build(
  jwks: URL,
  queries: RouteDispatcher = QUERIES,
  limits = DEFAULT_HTTP_LIMITS,
): KernelServer {
  return buildServer({
    build: { version: INFO.version, buildSha: INFO.buildSha },
    fitVerifier: createFitVerifier({
      keys: new JwksCache({
        url: jwks,
        clock: fixedClock,
        allowInsecureHttp: true,
        timeoutMs: 500,
      }),
      clock: fixedClock,
      issuer: FIT_TEST.issuer,
      appId: FIT_TEST.appId,
      algorithms: ['RS256'],
      allowedEnvironmentIds: [FIT_TEST.environmentId],
      environmentType: 'development',
      clockSkewSeconds: 60,
      maxLifetimeSeconds: 3_600,
    }),
    contextBuilder: new ContextBuilder({
      surfaces: new SurfaceRegistry(S01_SURFACES),
      tenants,
      clock: fixedClock,
      resolverTimeoutMs: 200,
      positiveTtlMs: 0,
      negativeTtlMs: 0,
    }),
    commands: NO_ROUTES,
    queries,
    pseudonymize,
    lag,
    logger: createLogger({ level: 'info' }, sink),
    limits,
  });
}

afterEach(() => {
  tenants.fail(null).delay(0).bind(INSTALLATION, TENANT);
});

beforeAll(async () => {
  signer = await FitSigner.start({ clock: fixedClock });
  app = build(signer.jwksUrl);
  jwksDownApp = build(new URL('http://127.0.0.1:9/.well-known/jwks.json'));
  await app.ready();
  await jwksDownApp.ready();
});

afterAll(async () => {
  await app.close();
  await jwksDownApp.close();
  await signer.stop();
});

const query = { query: 'getSystemStatus', schemaVersion: '1', params: {} };

async function callWithHeader(
  authorization: string | undefined,
  body: unknown = query,
  target = app,
) {
  return target.inject({
    method: 'POST',
    url: '/v1/query/getSystemStatus',
    headers: authorization === undefined ? {} : { authorization },
    payload: body as Record<string, unknown>,
  });
}

async function callStatus(token: string | undefined, body: unknown = query, target = app) {
  return callWithHeader(token === undefined ? undefined : `Bearer ${token}`, body, target);
}

describe('GET /v1/health', () => {
  it('is unauthenticated liveness with version and build', async () => {
    const res = await app.inject({ method: 'GET', url: '/v1/health' });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toMatchObject({
      ok: true,
      result: { status: 'ok', version: '0.0.0-dev', buildSha: BUILD_SHA },
    });
    expect(res.headers['x-pos-correlation-id']).toMatch(/^cor_[0-9A-HJKMNP-TV-Z]{26}$/);
  });
});

describe('POST /v1/query/getSystemStatus', () => {
  it('returns SystemStatus for a verified FIT (IF-02)', async () => {
    const res = await callStatus(await signer.sign());
    expect(res.statusCode).toBe(200);
    const body = res.json<{ ok: boolean; correlationId: string; result: unknown }>();
    expect(body).toEqual({
      ok: true,
      correlationId: res.headers['x-pos-correlation-id'],
      result: {
        service: 'procedureos-control-plane',
        version: '0.0.0-dev',
        buildSha: BUILD_SHA,
        environment: 'development',
        invocation: {
          verified: true,
          surface: 'UI_GLOBAL_PAGE',
          principalType: 'USER',
          installationBound: true,
        },
        serverTime: '2026-12-10T12:00:00.000Z',
      },
    });
    expect(invariants).toEqual([]);
  });

  it('refuses params the query does not take', async () => {
    const res = await callStatus(await signer.sign(), { ...query, params: { verbose: true } });
    expect(res.statusCode).toBe(400);
    expect(res.json()).toMatchObject({
      error: {
        code: 'VALIDATION_FAILED',
        fieldErrors: [{ path: 'params.verbose', code: 'UNRECOGNIZED_KEY' }],
      },
    });
  });

  it('echoes a well-formed inbound correlation ID and replaces a malformed one', async () => {
    const token = await signer.sign();
    const cid = 'cor_01JF0000000000000000000000';
    const good = await app.inject({
      method: 'POST',
      url: '/v1/query/getSystemStatus',
      headers: { authorization: `Bearer ${token}`, 'x-pos-correlation-id': cid },
      payload: query,
    });
    expect(good.headers['x-pos-correlation-id']).toBe(cid);
    const bad = await app.inject({
      method: 'POST',
      url: '/v1/query/getSystemStatus',
      headers: { authorization: `Bearer ${token}`, 'x-pos-correlation-id': 'evil\ninjected' },
      payload: query,
    });
    expect(bad.headers['x-pos-correlation-id']).not.toBe('evil\ninjected');
    expect(bad.headers['x-pos-correlation-id']).toMatch(/^cor_/);
  });

  it('returns identical 401 bodies (modulo correlationId) for every invalid FIT (S02-AC-002)', async () => {
    const variants = await signer.negativeVariants();
    expect(variants.length).toBeGreaterThan(15);
    const bodies = new Set<string>();
    for (const variant of variants) {
      const res = await callWithHeader(variant.header);
      expect({ variant: variant.name, status: res.statusCode }).toEqual({
        variant: variant.name,
        status: 401,
      });
      const body = res.json<{ error: { correlationId: string } }>();
      expect(body.error.correlationId).toBe(res.headers['x-pos-correlation-id']);
      bodies.add(JSON.stringify({ ...body, error: { ...body.error, correlationId: 'X' } }));
    }
    expect(bodies.size).toBe(1);
    expect(JSON.parse([...bodies][0] ?? '{}')).toEqual({
      ok: false,
      error: {
        code: 'UNAUTHENTICATED',
        message: 'The request could not be authenticated.',
        messageKey: 'pos.error.unauthenticated',
        retryable: false,
        correlationId: 'X',
      },
    });
  });

  it('rejects before body parsing: invalid FIT with invalid body is still 401', async () => {
    const res = await callStatus('garbage', { nonsense: true });
    expect(res.statusCode).toBe(401);
  });

  it('maps JWKS outage to 503 DEPENDENCY_UNAVAILABLE and never accepts', async () => {
    const res = await callStatus(await signer.sign(), query, jwksDownApp);
    expect(res.statusCode).toBe(503);
    expect(res.json()).toMatchObject({
      ok: false,
      error: { code: 'DEPENDENCY_UNAVAILABLE', retryable: true, retryAfterSeconds: 5 },
    });
  });

  it('reports an unbound installation without failing the diagnostics query', async () => {
    tenants.unbind(INSTALLATION);
    const res = await callStatus(await signer.sign());
    expect(res.statusCode).toBe(200);
    expect(res.json()).toMatchObject({ result: { invocation: { installationBound: false } } });
  });

  it('fails closed with 503 when the tenant resolver errors or times out (E-25)', async () => {
    tenants.fail();
    const failed = await callStatus(await signer.sign());
    expect(failed.statusCode).toBe(503);
    expect(failed.json()).toMatchObject({ error: { code: 'DEPENDENCY_UNAVAILABLE' } });
    tenants.fail(null).delay(500);
    const slow = await callStatus(await signer.sign());
    expect(slow.statusCode).toBe(503);
    expect(logLines.some((l) => l.includes('"reason":"FIT_RESOLVER_UNAVAILABLE"'))).toBe(true);
  });

  it('refuses a FIT from an unregistered module with the standard 401', async () => {
    logLines.length = 0;
    const res = await callStatus(
      await signer.sign({ app: { module: { type: 'x', key: 'other' } } }),
    );
    expect(res.statusCode).toBe(401);
    expect(res.json()).toMatchObject({ error: { code: 'UNAUTHENTICATED' } });
    const rejected = logLines.find((l) => l.includes('"reason":"FIT_MODULE_UNKNOWN"'));
    expect(rejected).toContain('"moduleKey":"other"');
    expect(res.body).not.toContain('other');
  });

  it('refuses a user surface invoked without an account', async () => {
    const res = await callStatus(await signer.sign({ principal: null }));
    expect(res.statusCode).toBe(401);
  });

  it('records token availability and never logs token values', async () => {
    logLines.length = 0;
    const token = await signer.sign();
    const res = await app.inject({
      method: 'POST',
      url: '/v1/query/getSystemStatus',
      headers: {
        authorization: `Bearer ${token}`,
        'x-forge-oauth-user': 'Bearer user-token-canary-0001',
      },
      payload: query,
    });
    expect(res.statusCode).toBe(200);
    const all = logLines.join('\n');
    expect(all).toContain('"forwardedTokens":["user"]');
    expect(all).not.toContain('user-token-canary-0001');
    expect(res.body).not.toContain('user-token-canary-0001');
  });

  it('validates the query envelope', async () => {
    const res = await callStatus(await signer.sign(), {
      query: 'getSystemStatus',
      schemaVersion: '2',
      params: {},
    });
    expect(res.statusCode).toBe(400);
    expect(res.json()).toMatchObject({ ok: false, error: { code: 'VALIDATION_FAILED' } });
  });

  it('ignores identity fields supplied in the body and logs a security signal', async () => {
    ignoredFields.length = 0;
    const res = await callStatus(await signer.sign(), {
      ...query,
      tenantId: 'tnt_attacker',
      params: { accountId: 'someone-else' },
    });
    expect(res.statusCode).toBe(200);
    expect(logLines.some((l) => l.includes('"security.client_identity_field"'))).toBe(true);
    expect(ignoredFields).toEqual(['tenantId', 'accountId']);
  });

  it('rejects oversized bodies as VALIDATION_FAILED / PAYLOAD_TOO_LARGE (no 413)', async () => {
    const res = await callStatus(await signer.sign(), { ...query, pad: 'x'.repeat(10_000) });
    expect(res.statusCode).toBe(400);
    expect(res.json()).toMatchObject({
      error: { code: 'VALIDATION_FAILED', fieldErrors: [{ code: 'PAYLOAD_TOO_LARGE' }] },
    });
  });

  it('returns NOT_FOUND envelopes for unknown routes', async () => {
    const res = await app.inject({ method: 'POST', url: '/v1/nope/doesNotExist', payload: {} });
    expect(res.statusCode).toBe(404);
    expect(res.json()).toMatchObject({ ok: false, error: { code: 'NOT_FOUND' } });
  });
});

describe('logging canaries (S01-DR-046)', () => {
  it('logs fit.verified with pseudonyms and never the token or a raw identifier', async () => {
    const token = await signer.sign();
    logLines.length = 0;
    await callStatus(token);
    const all = logLines.join('\n');
    expect(all).toContain('"msg":"fit.verified"');
    expect(all).toContain(
      `"principalHash":"${pseudonymize.principalHash({ type: 'USER', accountId: FIT_TEST.accountId })}"`,
    );
    expect(all).toMatch(/"principalHash":"[0-9a-f]{16}"/);
    expect(all).toMatch(/"installationHash":"[0-9a-f]{16}"/);
    expect(all).toMatch(/"cloudHash":"[0-9a-f]{16}"/);
    expect(all).toContain('"correlationId":"cor_');
    expect(all).not.toContain(token);
    expect(all).not.toContain(token.split('.')[2] ?? '<<none>>');
    expect(all).not.toContain(FIT_TEST.accountId);
    expect(all).not.toContain(FIT_TEST.installationId);
    expect(all).not.toContain(FIT_TEST.cloudId);
  });

  it('logs each request once as http.request with the allow-listed fields only', async () => {
    logLines.length = 0;
    await callStatus(await signer.sign());
    const requests = logLines
      .map((line) => JSON.parse(line) as Record<string, unknown>)
      .filter((line) => line['msg'] === 'http.request');
    expect(requests).toEqual([
      {
        ts: expect.any(String) as string,
        level: 'info',
        msg: 'http.request',
        service: 'procedureos-control-plane',
        correlationId: expect.stringMatching(/^cor_/) as string,
        method: 'POST',
        route: '/v1/query/:queryName',
        httpStatus: 200,
        durationMs: expect.any(Number) as number,
      },
    ]);
  });

  it('logs fit.rejected with the reason only', async () => {
    logLines.length = 0;
    await callStatus(signer.unsecured());
    const rejected = logLines.find((l) => l.includes('"fit.rejected"'));
    expect(rejected).toBeDefined();
    expect(rejected).toContain('"reason":"FIT_ALG_NOT_ALLOWED"');
    expect(rejected).not.toContain(FIT_TEST.accountId);
    expect(rejected).not.toContain('environmentId');
  });

  it('logs the environment ID of an authentic FIT from a non-allowed environment', async () => {
    logLines.length = 0;
    const res = await callStatus(
      await signer.sign({
        app: { environment: { type: 'STAGING', id: FIT_TEST.otherEnvironmentId } },
      }),
    );
    expect(res.statusCode).toBe(401);
    const rejected = logLines.find((l) => l.includes('"fit.rejected"'));
    expect(rejected).toContain('"reason":"FIT_ENVIRONMENT_NOT_ALLOWED"');
    expect(rejected).toContain(`"environmentId":"${FIT_TEST.otherEnvironmentId}"`);
    expect(rejected).not.toContain(FIT_TEST.accountId);
    expect(res.body).not.toContain(FIT_TEST.otherEnvironmentId);
  });
});

describe('HTTP surface (T02-014)', () => {
  /** Body with the correlation ID blanked: NOT_FOUND must be byte-identical everywhere. */
  const normalized = (res: { body: string }): string => {
    const body = JSON.parse(res.body) as { error: Record<string, unknown> };
    return JSON.stringify({ ...body, error: { ...body.error, correlationId: 'X' } });
  };
  let NOT_FOUND_BODY = '';

  beforeAll(async () => {
    NOT_FOUND_BODY = normalized(await app.inject({ method: 'GET', url: '/no/such/path' }));
  });

  it('answers HEAD and unknown methods with the NOT_FOUND envelope', async () => {
    expect(JSON.parse(NOT_FOUND_BODY)).toMatchObject({ ok: false, error: { code: 'NOT_FOUND' } });
    expect((await app.inject({ method: 'HEAD', url: '/v1/health' })).statusCode).toBe(404);
    const get = await app.inject({ method: 'GET', url: '/v1/query/getSystemStatus' });
    expect(get.statusCode).toBe(404);
    expect(normalized(get)).toBe(NOT_FOUND_BODY);
  });

  it('sets the security headers on success and on errors', async () => {
    for (const res of [
      await app.inject({ method: 'GET', url: '/v1/health' }),
      await app.inject({ method: 'GET', url: '/nope' }),
      await callStatus(undefined),
    ]) {
      expect(res.headers).toMatchObject({
        'content-type': 'application/json; charset=utf-8',
        'cache-control': 'no-store',
        'x-content-type-options': 'nosniff',
      });
    }
  });

  it('reports 503 on /v1/health while the event loop lags 1 s or more', async () => {
    lag.value = 1_000;
    try {
      const res = await app.inject({ method: 'GET', url: '/v1/health' });
      expect(res.statusCode).toBe(503);
      expect(res.body).not.toContain('lag');
    } finally {
      lag.value = 0;
    }
    expect((await app.inject({ method: 'GET', url: '/v1/health' })).statusCode).toBe(200);
  });

  it('authenticates before revealing whether a command or query exists', async () => {
    const anonymous = await app.inject({ method: 'POST', url: '/v1/cmd/anything', payload: {} });
    expect(anonymous.statusCode).toBe(401);
    const token = await signer.sign();
    for (const url of ['/v1/cmd/anything', '/v1/query/nothing']) {
      const res = await app.inject({
        method: 'POST',
        url,
        headers: { authorization: `Bearer ${token}` },
        payload: {},
      });
      expect(res.statusCode).toBe(404);
      expect(normalized(res)).toBe(NOT_FOUND_BODY);
    }
  });

  it('answers 503 at the request deadline and ignores the late result (S02-DR-029)', async () => {
    const slowApp = build(signer.jwksUrl, slowQueries, {
      ...DEFAULT_HTTP_LIMITS,
      queryDeadlineMs: 100,
    });
    try {
      logLines.length = 0;
      const res = await slowApp.inject({
        method: 'POST',
        url: '/v1/query/slow',
        headers: { authorization: `Bearer ${await signer.sign()}` },
        payload: {},
      });
      expect(res.statusCode).toBe(503);
      expect(res.headers['retry-after']).toBe('5');
      expect(res.json()).toMatchObject({ error: { code: 'DEPENDENCY_UNAVAILABLE' } });
      expect(logLines.some((l) => l.includes('"http.deadline_exceeded"'))).toBe(true);
    } finally {
      await slowApp.close();
    }
  });
});
