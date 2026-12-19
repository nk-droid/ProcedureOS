import { Writable } from 'node:stream';
import { AGENT_HUMAN_ONLY } from '@procedureos/contracts';
import type { AgentAnswer, AgentBusResult, TenantId } from '@procedureos/contracts';
import { KernelError, Secret } from '@procedureos/kernel';
import { FIT_TEST, FakeTenantResolver, FitSigner, FixedClock } from '@procedureos/kernel/testing';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { ContextBuilder } from '../fit/context-builder.js';
import { JwksCache } from '../fit/jwks-cache.js';
import { AGENT_SURFACES, S01_SURFACES, SurfaceRegistry } from '../fit/surface-registry.js';
import { createFitVerifier } from '../fit/verify-fit.js';
import { createLogger, telemetryPseudonyms } from '../logging.js';
import { NO_ROUTES } from './dispatch.js';
import type { RouteDispatcher } from './dispatch.js';
import { appPathOf } from './routes/agent-route.js';
import type { AgentGatewayService } from './routes/agent-route.js';
import { DEFAULT_HTTP_LIMITS, buildServer } from './server.js';
import type { KernelServer } from './server.js';

const clock = new FixedClock('2026-12-10T12:00:00.000Z');
const TENANT = 'tnt_01JF0000000000000000000000' as TenantId;
const tenants = new FakeTenantResolver().bind(
  {
    cloudId: FIT_TEST.cloudId,
    environmentId: FIT_TEST.environmentId,
    installationId: FIT_TEST.installationId,
  },
  TENANT,
);

const logLines: string[] = [];
const sink = new Writable({
  write(chunk: Buffer, _enc, cb) {
    logLines.push(chunk.toString('utf8'));
    cb();
  },
});

const answer = (tool: string): AgentAnswer => ({
  status: 'OK',
  tool: tool as AgentAnswer['tool'],
  summary: 'ok',
  data: {},
  links: [],
  limits: [],
  humanOnly: AGENT_HUMAN_ONLY,
});

/** What the stub gateway saw, and the bus answers it got when it asked. */
const seen: { tool?: string; body?: unknown; query?: AgentBusResult; account?: string }[] = [];

const gateway: AgentGatewayService = {
  has: (key) => key === 'explain-route' || key === 'open-obligations',
  async invoke({ toolKey, body, bus, ctx }) {
    const result = await bus.query('getExecution', { runId: 'run_X' });
    seen.push({ tool: toolKey, body, query: result, account: ctx.accountId });
    return { answer: answer(toolKey), bodyKeys: ['issueKey', 'context'] };
  },
};

/** A query bus that rejects the way the kernel does, carrying detail that must not leak. */
const queries: RouteDispatcher = {
  describe: () => ({ tenantBinding: 'REQUIRED' }),
  dispatch: () => Promise.reject(new KernelError('NOT_FOUND', 'row 42 of secret_table is hidden')),
};

let signer: FitSigner;
let app: KernelServer;

beforeAll(async () => {
  signer = await FitSigner.start({ clock });
  app = buildServer({
    build: { version: '0.0.0-dev', buildSha: 'abc1234'.padEnd(40, '0') },
    fitVerifier: createFitVerifier({
      keys: new JwksCache({
        url: signer.jwksUrl,
        clock,
        allowInsecureHttp: true,
        timeoutMs: 500,
      }),
      clock,
      issuer: FIT_TEST.issuer,
      appId: FIT_TEST.appId,
      algorithms: ['RS256'],
      allowedEnvironmentIds: [FIT_TEST.environmentId],
      environmentType: 'development',
      clockSkewSeconds: 60,
      maxLifetimeSeconds: 3_600,
    }),
    contextBuilder: new ContextBuilder({
      surfaces: new SurfaceRegistry([
        ...S01_SURFACES,
        ...AGENT_SURFACES,
        {
          moduleKey: 'pos-trigger',
          surface: 'PRODUCT_TRIGGER',
          principal: 'APP',
          appReason: 'PRODUCT_TRIGGER',
        },
      ]),
      tenants,
      clock,
      positiveTtlMs: 0,
      negativeTtlMs: 0,
    }),
    commands: NO_ROUTES,
    queries,
    agent: gateway,
    pseudonymize: telemetryPseudonyms(new Secret(new Uint8Array(32).fill(7))),
    lag: { lagMs: () => 0 },
    logger: createLogger({ level: 'info' }, sink),
    limits: DEFAULT_HTTP_LIMITS,
  });
  await app.ready();
});

afterAll(async () => {
  await app.close();
  await signer.stop();
});

beforeEach(() => {
  seen.length = 0;
  logLines.length = 0;
});

async function call(
  tool: string,
  moduleKey: string | undefined,
  options: {
    body?: unknown;
    headers?: Record<string, string>;
    anonymous?: boolean;
    app?: boolean;
  } = {},
) {
  const token = await signer.sign({
    ...(options.app === true ? { principal: null } : {}),
    ...(moduleKey === undefined
      ? {}
      : { app: { module: { type: 'rovo:action', key: moduleKey } } }),
  });
  return app.inject({
    method: 'POST',
    url: `/v1/agent/${tool}`,
    headers: {
      ...(options.anonymous === true ? {} : { authorization: `Bearer ${token}` }),
      ...options.headers,
    },
    payload: (options.body ?? {}) as Record<string, unknown>,
  });
}

describe('POST /v1/agent/:toolKey', () => {
  it('refuses an unauthenticated call before anything else', async () => {
    const res = await call('explain-route', 'pos-explain-route', { anonymous: true });
    expect(res.statusCode).toBe(401);
    const unknown = await call('nope', 'pos-guide', { anonymous: true });
    expect(unknown.statusCode).toBe(401);
    expect(seen).toEqual([]);
  });

  it('refuses a UI (USER) and an APP caller', async () => {
    for (const res of [
      await call('explain-route', undefined),
      await call('explain-route', 'pos-issue-panel'),
      await call('explain-route', 'pos-trigger', { app: true }),
    ]) {
      expect(res.statusCode).toBe(403);
      expect(res.json()).toMatchObject({ ok: false, error: { code: 'FORBIDDEN' } });
    }
    expect(seen).toEqual([]);
  });

  it('refuses a surface whose tool is another one, and serves the matching action or endpoint key', async () => {
    const mismatch = await call('explain-route', 'pos-open-obligations');
    expect(mismatch.statusCode).toBe(403);
    expect(mismatch.json()).toMatchObject({ error: { code: 'FORBIDDEN' } });
    const mismatchEp = await call('open-obligations', 'pos-explain-route-ep');
    expect(mismatchEp.statusCode).toBe(403);
    expect(seen).toEqual([]);
    for (const key of ['pos-explain-route', 'pos-explain-route-ep']) {
      expect((await call('explain-route', key)).statusCode).toBe(200);
    }
    expect(seen).toHaveLength(2);
  });

  it('lets the agent and MCP surfaces call any tool', async () => {
    for (const key of ['pos-guide', 'pos-mcp']) {
      const res = await call('open-obligations', key);
      expect(res.statusCode).toBe(200);
      expect(res.json()).toMatchObject({
        status: 'OK',
        tool: 'open-obligations',
        humanOnly: AGENT_HUMAN_ONLY,
      });
    }
  });

  it('answers an unknown tool NOT_FOUND once authenticated, even for a draft tool the gateway lacks', async () => {
    const res = await call('approve-everything', 'pos-guide');
    expect(res.statusCode).toBe(404);
    expect(res.json()).toMatchObject({ error: { code: 'NOT_FOUND' } });
    expect((await call('draft-from-sop', 'pos-guide')).statusCode).toBe(404);
  });

  it('refuses a sample-workspace header for an agent', async () => {
    const res = await call('explain-route', 'pos-explain-route', {
      headers: { 'x-pos-workspace': 'sample', 'x-pos-persona': 'quality-reviewer' },
    });
    expect(res.statusCode).toBeGreaterThanOrEqual(400);
    expect(res.statusCode).toBeLessThan(500);
    expect(JSON.stringify(res.json())).toContain('SAMPLE_WORKSPACE_NOT_ALLOWED');
    expect(seen).toEqual([]);
  });

  it('hands the tool the verified account and a bus that returns the safe failure only', async () => {
    await call('explain-route', 'pos-explain-route', { body: { issueKey: 'QR-101' } });
    const [first] = seen;
    expect(first?.account).toBe(FIT_TEST.accountId);
    expect(first?.query).toMatchObject({ ok: false, failure: { code: 'NOT_FOUND' } });
    expect(JSON.stringify(first?.query)).not.toContain('secret_table');
  });

  it('logs the tool, status, duration and body key names, never values', async () => {
    await call('explain-route', 'pos-explain-route', {
      body: { issueKey: 'SECRET-VALUE-1', context: { jira: { issueKey: 'SECRET-VALUE-2' } } },
    });
    const line = logLines
      .map((l) => JSON.parse(l) as Record<string, unknown>)
      .find((l) => l['msg'] === 'agent.call');
    expect(line).toMatchObject({
      tool: 'explain-route',
      status: 'OK',
      bodyKeys: ['issueKey', 'context'],
    });
    expect(typeof line?.['durationMs']).toBe('number');
    expect(logLines.join('')).not.toContain('SECRET-VALUE');
  });
});

describe('appPathOf', () => {
  it('reads the app and environment of the verified token, and nothing else', () => {
    const app = '11111111-2222-3333-4444-555555555555';
    const env = '66666666-7777-8888-9999-000000000000';
    expect(appPathOf(`ari:cloud:ecosystem::environment/${app}/${env}`)).toBe(
      `/jira/apps/${app}/${env}`,
    );
    for (const odd of [undefined, '', env, `ari:cloud:ecosystem::environment/${app}/../x`]) {
      expect(appPathOf(odd)).toBeUndefined();
    }
  });
});
