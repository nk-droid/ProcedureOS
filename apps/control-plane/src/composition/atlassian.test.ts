import { Writable } from 'node:stream';
import {
  GatewayError,
  createForgeRemoteTransport,
  createGatewayCore,
} from '@procedureos/atlassian-gateway';
import type {
  FetchInit,
  FetchLike,
  RequestTokenSource,
  UpstreamRequest,
} from '@procedureos/atlassian-gateway';
import { ERROR_CATALOG } from '@procedureos/contracts';
import type { Instant, TenantId } from '@procedureos/contracts';
import { Secret } from '@procedureos/kernel';
import {
  FIT_TEST,
  FakeTenantResolver,
  FixedClock,
  trustedContext,
} from '@procedureos/kernel/testing';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { ContextBuilder } from '../kernel/fit/context-builder.js';
import { S01_SURFACES, SurfaceRegistry } from '../kernel/fit/surface-registry.js';
import { claimGatewayTokenReader } from '../kernel/fit/token-vault.js';
import type { FitDerivedContext, FitVerifier } from '../kernel/fit/types.js';
import { NO_ROUTES } from '../kernel/http/dispatch.js';
import type { RouteDispatcher } from '../kernel/http/dispatch.js';
import { buildServer } from '../kernel/http/server.js';
import type { KernelServer } from '../kernel/http/server.js';
import { createLogger, telemetryPseudonyms } from '../kernel/logging.js';
import { directoryCall } from '../modules/iam/infra/gateway-directory.js';
import { composeAtlassianTokens, composeJiraClients, gatewayLogHooks } from './atlassian.js';

const USER_TOKEN = 'user-token-canary-Uv90';
const SYSTEM_TOKEN = 'system-token-canary-Wx12';
const FIT_HEADER = 'Bearer header.payload.signature';
const TENANT = 'tnt_01JF0000000000000000000000' as TenantId;
const ISSUE_URL = `https://api.atlassian.com/ex/jira/${FIT_TEST.cloudId}/rest/api/3/issue/10001`;

const clock = new FixedClock('2026-12-11T09:00:01.000Z');
const fit: FitDerivedContext = {
  installationId: FIT_TEST.installationId,
  cloudId: FIT_TEST.cloudId,
  appId: FIT_TEST.appId,
  environment: { type: 'development', id: FIT_TEST.environmentId },
  principal: { kind: 'USER', accountId: FIT_TEST.accountId },
  moduleKey: FIT_TEST.moduleKey,
  moduleType: FIT_TEST.moduleType,
  issuedAt: '2026-12-11T09:00:00.000Z' as Instant,
  expiresAt: '2026-12-11T09:05:00.000Z' as Instant,
};
/** FIT verification is covered elsewhere; this suite is about what happens to tokens after it. */
const fitVerifier: FitVerifier = {
  verify: (header) =>
    header === FIT_HEADER ? Promise.resolve(fit) : Promise.reject(new Error('unexpected FIT')),
};

const fetchCalls: { url: string; init: FetchInit }[] = [];
let nextStatus = 200;
const fakeFetch: FetchLike = (url, init) => {
  fetchCalls.push({ url, init });
  const body = new TextEncoder().encode(JSON.stringify({ id: '10001', key: 'QA-1' }));
  return Promise.resolve({
    status: nextStatus,
    headers: { get: (name) => (name === 'content-type' ? 'application/json' : null) },
    body: new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(body);
        controller.close();
      },
    }),
  });
};

const tokens = composeAtlassianTokens({ clock, read: claimGatewayTokenReader() });
const logLines: string[] = [];
const logger = createLogger(
  { level: 'trace' },
  new Writable({
    write(chunk: Buffer, _encoding, callback) {
      logLines.push(chunk.toString('utf8'));
      callback();
    },
  }),
);

const readIssue: UpstreamRequest<{ id: string }> = {
  product: 'JIRA',
  method: 'GET',
  path: '/rest/api/3/issue/10001',
  operation: 'jira.getIssue',
  kind: 'READ',
  schema: {
    safeParse: (value) => {
      const id = (value as { id?: unknown } | null)?.id;
      return typeof id === 'string' ? { success: true, data: { id } } : { success: false };
    },
  },
};

/** The token scope each dispatch ran in, to check it is empty once the response ended. */
const scopes: (RequestTokenSource | undefined)[] = [];

/** A query that reads one Jira issue as the user through the real gateway pipeline. */
const probe: RouteDispatcher = {
  describe: (name) => (name === 'probe.readIssue' ? { tenantBinding: 'REQUIRED' } : undefined),
  async dispatch({ built, log }) {
    scopes.push(tokens.scope.current());
    if (!built.bound) throw new Error('expected a bound context');
    const core = createGatewayCore({
      transport: createForgeRemoteTransport({ fetch: fakeFetch, tokens: tokens.provider, clock }),
      clock,
      hooks: {
        onRequest: (signal) => {
          log.info({ signal }, 'gateway.request');
        },
      },
    });
    try {
      const result = await core.execute(
        { ctx: built.context, operationClass: 'DISPLAY_READ', as: 'USER' },
        readIssue,
      );
      return { status: 200, body: { ok: true, result: result.value, meta: result.meta } };
    } catch (error) {
      if (!(error instanceof GatewayError)) throw error;
      log.warn({ code: error.code, detail: error.detail }, 'probe.failed');
      return {
        status: ERROR_CATALOG[error.code].httpStatus,
        body: { ok: false, code: error.code },
      };
    }
  },
};

let app: KernelServer;

beforeAll(async () => {
  app = buildServer({
    build: { version: '0.0.0-dev', buildSha: 'abc1234'.padEnd(40, '0') },
    fitVerifier,
    contextBuilder: new ContextBuilder({
      surfaces: new SurfaceRegistry(S01_SURFACES),
      tenants: new FakeTenantResolver().bind(
        {
          cloudId: FIT_TEST.cloudId,
          environmentId: FIT_TEST.environmentId,
          installationId: FIT_TEST.installationId,
        },
        TENANT,
      ),
      clock,
    }),
    commands: tokens.scoped(NO_ROUTES),
    queries: tokens.scoped(probe),
    pseudonymize: telemetryPseudonyms(new Secret(new Uint8Array(32).fill(7))),
    lag: { lagMs: () => 0 },
    logger,
  });
  // A careless handler that logs every header it sees: stripping must leave nothing to log.
  app.addHook('preHandler', (request, _reply, done) => {
    request.log.info(
      { headers: request.headers, rawHeaders: request.raw.rawHeaders },
      'test.headers_seen',
    );
    done();
  });
  await app.ready();
});

afterAll(async () => {
  await app.close();
});

beforeEach(() => {
  logLines.length = 0;
  fetchCalls.length = 0;
  scopes.length = 0;
  nextStatus = 200;
});

const call = (headers: Readonly<Record<string, string>>) =>
  app.inject({
    method: 'POST',
    url: '/v1/query/probe.readIssue',
    headers: { authorization: FIT_HEADER, 'content-type': 'application/json', ...headers },
    payload: '{}',
  });

const FORWARDED = {
  'x-forge-oauth-user': `Bearer ${USER_TOKEN}`,
  'x-forge-oauth-system': SYSTEM_TOKEN,
};

function expectNoToken(...texts: string[]): void {
  const all = texts.join('\n');
  expect(all).not.toContain(USER_TOKEN);
  expect(all).not.toContain(SYSTEM_TOKEN);
}

describe('Forge Remote tokens through a full request (T15-006, S15-DR-018)', () => {
  it('sends the user token to Atlassian and never logs or returns it', async () => {
    const res = await call(FORWARDED);
    expect(res.statusCode).toBe(200);
    expect(res.json()).toMatchObject({
      ok: true,
      result: { id: '10001' },
      meta: { principalUsed: 'USER', transport: 'FORGE_REMOTE' },
    });
    expect(fetchCalls.map((c) => [c.url, c.init.headers['authorization']])).toEqual([
      [ISSUE_URL, `Bearer ${USER_TOKEN}`],
    ]);

    const logs = logLines.join('');
    expect(logs).toContain('"msg":"test.headers_seen"');
    expect(logs).toContain('"msg":"gateway.request"');
    expect(logs).toContain('"msg":"http.request"');
    expect(logs).toContain('"forwardedTokens":["user","app"]');
    expect(logs).not.toContain('x-forge-oauth');
    expectNoToken(logs, res.body, JSON.stringify(res.headers));
  });

  it('drops the tokens when the response ends', async () => {
    await call(FORWARDED);
    const [source] = scopes;
    expect(source?.cloudId).toBe(FIT_TEST.cloudId);
    expect(source?.read('USER')).toBeNull();
    expect(source?.read('APP')).toBeNull();
  });

  it('keeps tokens out of logs when the upstream rejects the call', async () => {
    nextStatus = 401;
    const res = await call(FORWARDED);
    expect(res.statusCode).toBe(ERROR_CATALOG.SOURCE_ACCESS_DENIED.httpStatus);
    expect(fetchCalls).toHaveLength(1);
    expectNoToken(logLines.join(''), res.body);
  });

  it('answers UNAUTHENTICATED without a user token and never calls as the app (E-01)', async () => {
    const res = await call({ 'x-forge-oauth-system': SYSTEM_TOKEN });
    expect(res.statusCode).toBe(401);
    expect(res.json()).toEqual({ ok: false, code: 'UNAUTHENTICATED' });
    expect(fetchCalls).toHaveLength(0);
    expectNoToken(logLines.join(''), res.body);
  });
});

describe('composeJiraClients (T03-015)', () => {
  it('reads a user’s groups as the app with the request’s system token', async () => {
    const calls: { url: string; init: FetchInit }[] = [];
    const fetchGroups: FetchLike = (url, init) => {
      calls.push({ url, init });
      const body = new TextEncoder().encode(JSON.stringify([{ name: 'G', groupId: 'grp-1' }]));
      return Promise.resolve({
        status: 200,
        headers: { get: () => null },
        body: new ReadableStream<Uint8Array>({
          start(controller) {
            controller.enqueue(body);
            controller.close();
          },
        }),
      });
    };
    const jira = composeJiraClients({ clock, tokens: tokens.provider, fetch: fetchGroups });
    const ctx = trustedContext({ tenantId: TENANT, cloudId: FIT_TEST.cloudId });
    const source: RequestTokenSource = {
      cloudId: FIT_TEST.cloudId,
      receivedAt: clock.now(),
      read: (as) => (as === 'APP' ? SYSTEM_TOKEN : USER_TOKEN),
    };
    const result = await tokens.scope.run(source, () =>
      jira(directoryCall(ctx, '2026-12-11T09:00:02.500Z' as Instant)).getUserGroups('acc-1'),
    );
    expect(result).toMatchObject({ groups: [{ groupId: 'grp-1' }], truncated: false });
    expect(calls.map((c) => [c.url, c.init.headers['authorization']])).toEqual([
      [
        `https://api.atlassian.com/ex/jira/${FIT_TEST.cloudId}/rest/api/3/user/groups?accountId=acc-1`,
        `Bearer ${SYSTEM_TOKEN}`,
      ],
    ]);
  });
});

describe('gatewayLogHooks', () => {
  it('logs a failed upstream call as a warning with its labels, and a good one as info', () => {
    const lines: string[] = [];
    const log = createLogger(
      { level: 'info' },
      new Writable({
        write(chunk: Buffer, _encoding, callback) {
          lines.push(chunk.toString('utf8'));
          callback();
        },
      }),
    );
    const hooks = gatewayLogHooks(log);
    const base = {
      event: 'gateway.request',
      tenantId: TENANT,
      correlationId: 'cor_01HZY0000000000000000000AB',
      product: 'JIRA',
      operation: 'jira.searchJql',
      operationClass: 'DISPLAY_READ',
      as: 'USER',
      transport: 'FORGE_REMOTE',
      attempt: 0,
      durationMs: 12,
    } as const;
    hooks.onRequest?.({ ...base, outcome: 'ok', row: 'OK', health: 'HEALTHY' } as never);
    hooks.onRequest?.({
      ...base,
      outcome: 'UNAUTHENTICATED',
      row: 'HTTP_401',
      health: 'NONE',
      httpStatus: 401,
    } as never);
    const [ok, failed] = lines.map((line) => JSON.parse(line) as Record<string, unknown>);
    expect(ok).toMatchObject({ level: 'info', msg: 'gateway.request', result: 'ok' });
    expect(failed).toMatchObject({
      level: 'warn',
      msg: 'gateway.request',
      operation: 'jira.searchJql',
      operationClass: 'DISPLAY_READ',
      gatewayMode: 'USER',
      result: 'UNAUTHENTICATED',
      upstreamRow: 'HTTP_401',
      httpStatus: 401,
    });
  });
});
