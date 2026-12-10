import { Writable } from 'node:stream';
import { formatInstant } from '@procedureos/contracts';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  FitSigner,
  TEST_ACCOUNT_ID,
  TEST_APP_ID,
  TEST_ENV_ID,
  TEST_ISSUER,
} from '../../../test/support/fit-signer.js';
import type { Clock } from '../clock.js';
import { createFitVerifier } from '../fit/verify-fit.js';
import { createLogger } from '../logging.js';
import { buildServer } from './server.js';
import type { KernelServer } from './server.js';

const fixedClock: Clock = {
  now: () => formatInstant(new Date('2026-12-10T12:00:00.000Z')),
  nowEpochSeconds: () => 1_797_000_000,
};
const BUILD_SHA = 'abc1234'.padEnd(40, '0');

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

function build(jwks: URL): KernelServer {
  return buildServer({
    config: {
      POS_VERSION: '0.0.0-dev',
      POS_BUILD_SHA: BUILD_SHA,
      FORGE_ENVIRONMENT_TYPE: 'development',
      POS_LOG_HASH_SALT: 'test-salt-0123456789',
      BODY_LIMIT_BYTES: 4096,
    },
    fitVerifier: createFitVerifier({
      jwks,
      issuer: TEST_ISSUER,
      appId: TEST_APP_ID,
      algorithms: ['RS256'],
      allowedEnvironmentIds: [TEST_ENV_ID],
      clockToleranceSeconds: 60,
      maxLifetimeSeconds: 3_600,
      jwksTimeoutMs: 500,
    }),
    clock: fixedClock,
    logger: createLogger({ level: 'info' }, sink),
  });
}

beforeAll(async () => {
  signer = await FitSigner.start();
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

async function callStatus(token: string | undefined, body: unknown = query, target = app) {
  return target.inject({
    method: 'POST',
    url: '/v1/query/getSystemStatus',
    headers: token === undefined ? {} : { authorization: `Bearer ${token}` },
    payload: body as Record<string, unknown>,
  });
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

  it('returns identical 401 bodies (modulo correlationId) for every invalid FIT', async () => {
    const now = FitSigner.nowSeconds();
    const tokens: (string | undefined)[] = [
      undefined,
      'garbage',
      await signer.tampered(),
      signer.unsecured(),
      await signer.hs256(),
      await signer.sign({ iat: now - 600, exp: now - 120 }),
      await signer.sign({ aud: 'ari:cloud:ecosystem::app/99999999-9999-4999-8999-999999999999' }),
      await signer.sign({ iss: 'nope' }),
      await signer.sign({ app: { environment: { type: 'STAGING', id: 'env-stg-0002' } } }),
      await signer.sign({}, { otherKey: true }),
    ];
    const bodies = new Set<string>();
    for (const token of tokens) {
      const res = await callStatus(token);
      expect(res.statusCode).toBe(401);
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
    const res = await callStatus(await signer.sign(), {
      ...query,
      tenantId: 'tnt_attacker',
      params: { accountId: 'someone-else' },
    });
    expect(res.statusCode).toBe(200);
    expect(logLines.some((l) => l.includes('"security.body_identity_ignored"'))).toBe(true);
  });

  it('rejects oversized bodies as VALIDATION_FAILED / PAYLOAD_TOO_LARGE (no 413)', async () => {
    const res = await callStatus(await signer.sign(), { ...query, pad: 'x'.repeat(10_000) });
    expect(res.statusCode).toBe(400);
    expect(res.json()).toMatchObject({
      error: { code: 'VALIDATION_FAILED', fieldErrors: [{ code: 'PAYLOAD_TOO_LARGE' }] },
    });
  });

  it('returns NOT_FOUND envelopes for unknown routes', async () => {
    const res = await app.inject({ method: 'POST', url: '/v1/cmd/doesNotExist', payload: {} });
    expect(res.statusCode).toBe(404);
    expect(res.json()).toMatchObject({ ok: false, error: { code: 'NOT_FOUND' } });
  });
});

describe('logging canaries (S01-DR-046)', () => {
  it('logs fit.verified with hashed accountId and never the token or raw accountId', async () => {
    const token = await signer.sign();
    logLines.length = 0;
    await callStatus(token);
    const all = logLines.join('\n');
    expect(all).toContain('"fit.verified"');
    expect(all).toMatch(/"accountIdHash":"[0-9a-f]{64}"/);
    expect(all).toContain('"installationId"');
    expect(all).toContain('"correlationId":"cor_');
    expect(all).not.toContain(token);
    expect(all).not.toContain(token.split('.')[2] ?? '<<none>>');
    expect(all).not.toContain(TEST_ACCOUNT_ID);
  });

  it('logs fit.rejected with the reason only', async () => {
    logLines.length = 0;
    await callStatus(signer.unsecured());
    const rejected = logLines.find((l) => l.includes('"fit.rejected"'));
    expect(rejected).toBeDefined();
    expect(rejected).toContain('"reason":"FIT_ALG_NOT_ALLOWED"');
    expect(rejected).not.toContain(TEST_ACCOUNT_ID);
    expect(rejected).not.toContain('environmentId');
  });

  it('logs the environment ID of an authentic FIT from a non-allowed environment', async () => {
    logLines.length = 0;
    const res = await callStatus(
      await signer.sign({ app: { environment: { type: 'STAGING', id: 'env-stg-0002' } } }),
    );
    expect(res.statusCode).toBe(401);
    const rejected = logLines.find((l) => l.includes('"fit.rejected"'));
    expect(rejected).toContain('"reason":"FIT_ENVIRONMENT_NOT_ALLOWED"');
    expect(rejected).toContain('"environmentId":"env-stg-0002"');
    expect(rejected).not.toContain(TEST_ACCOUNT_ID);
    expect(res.body).not.toContain('env-stg-0002');
  });
});
