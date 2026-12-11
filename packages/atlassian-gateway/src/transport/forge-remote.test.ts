import { inspect } from 'node:util';
import { describe, expect, it } from 'vitest';
import type { Instant, Principal } from '@procedureos/contracts';
import { PRINCIPALS, TENANT, contextFor } from '../../test/support/context.js';
import { ManualTime } from '../../test/support/manual-time.js';
import { response } from '../../test/support/scripted-transport.js';
import type { GatewayCall } from '../call.js';
import { GatewayError } from '../errors/gateway-error.js';
import type { GatewayHooks } from '../hooks.js';
import type { ResponseSchema } from '../http/json-body.js';
import { createGatewayCore } from '../http/request.js';
import type { UpstreamRequest } from '../http/request.js';
import type { GatewayMode, GatewayOperationClass } from '../policy/operation-class.js';
import {
  FORGE_REMOTE_API,
  createForgeRemoteTransport,
  forgeRemoteUrl,
  isAllowedApiUrl,
} from './forge-remote.js';
import type { FetchInit, FetchLike } from './forge-remote.js';
import { RequestTokenScope, TokenLeaseStore, createTokenProvider } from './token-provider.js';
import type { RequestTokenSource } from './token-provider.js';
import { TransportError, TransportRefusal } from './transport.js';
import type { TransportRequest, TransportResponse } from './transport.js';

const USER_TOKEN = 'user-token-canary-Gh78';
const SYSTEM_TOKEN = 'system-token-canary-Ij90';
const LEASED_TOKEN = 'leased-token-canary-Kl12';
const FRESH_TOKEN = 'fresh-token-canary-Mn34';
const CANARIES = [USER_TOKEN, SYSTEM_TOKEN, LEASED_TOKEN, FRESH_TOKEN];
const START = '2026-12-10T12:00:00.000Z' as Instant;
const START_MS = Date.parse(START);
const MINUTE = 60_000;
const at = (ms: number): Instant => new Date(ms).toISOString() as Instant;

type FetchReply = (url: string, init: FetchInit) => Promise<TransportResponse>;

/** Plays `replies` in order, then repeats the last; records every call. Never touches a network. */
class FakeFetch {
  readonly calls: { readonly url: string; readonly init: FetchInit }[] = [];
  readonly #replies: FetchReply[];

  constructor(replies: readonly FetchReply[]) {
    this.#replies = [...replies];
  }

  readonly fetch: FetchLike = (url, init) => {
    this.calls.push({ url, init });
    const reply = this.#replies.length > 1 ? this.#replies.shift() : this.#replies[0];
    if (reply === undefined) return Promise.reject(new Error('no scripted reply'));
    return reply(url, init);
  };

  bearers(): (string | undefined)[] {
    return this.calls.map((call) => call.init.headers['authorization']);
  }
}

const ok =
  (value: unknown): FetchReply =>
  () =>
    Promise.resolve(response(200, JSON.stringify(value), { 'content-type': 'application/json' }));
const status =
  (code: number): FetchReply =>
  () =>
    Promise.resolve(response(code, '{"message":"upstream text"}'));
const fetchFails =
  (code?: string): FetchReply =>
  () =>
    Promise.reject(
      new TypeError(
        'fetch failed',
        code === undefined ? undefined : { cause: Object.assign(new Error(code), { code }) },
      ),
    );

/** A request source like the kernel builds from its vault. */
function source(
  tokens: Partial<Record<GatewayMode, string>>,
  cloudId = 'cloud-1',
): RequestTokenSource {
  return { cloudId, receivedAt: START, read: (as) => tokens[as] ?? null };
}

function setup(replies: readonly FetchReply[]) {
  const time = new ManualTime(START);
  const scope = new RequestTokenScope();
  const leases = new TokenLeaseStore(time);
  const tokens = createTokenProvider({ scope, leases, clock: time });
  const fake = new FakeFetch(replies);
  const transport = createForgeRemoteTransport({ fetch: fake.fetch, tokens, clock: time });
  return { time, scope, leases, tokens, fake, transport };
}

const ISSUE_PATH = '/rest/api/3/issue/10001';
const getIssue: TransportRequest = { product: 'JIRA', method: 'GET', path: ISSUE_PATH };
const userCtx = contextFor(PRINCIPALS.USER);
const jobCtx = contextFor(PRINCIPALS.SYSTEM_JOB);
const send = (
  env: ReturnType<typeof setup>,
  request: TransportRequest,
  as: GatewayMode,
  ctx = as === 'USER' ? userCtx : jobCtx,
) => env.transport.send(request, { as, ctx, signal: new AbortController().signal });

async function refusalOf(promise: Promise<unknown>): Promise<string> {
  try {
    await promise;
  } catch (error) {
    if (error instanceof TransportRefusal) return error.reason;
    throw error;
  }
  throw new Error('expected a refusal');
}

describe('forgeRemoteUrl and the host allow-list (S15-DR-019)', () => {
  it('derives the product base from the verified cloud ID', () => {
    const url = (product: TransportRequest['product'], path: string) =>
      forgeRemoteUrl({ product, path }, 'cloud-1')?.href;
    expect(url('JIRA', ISSUE_PATH)).toBe(`https://api.atlassian.com/ex/jira/cloud-1${ISSUE_PATH}`);
    expect(url('CONFLUENCE', '/wiki/api/v2/pages/42')).toBe(
      'https://api.atlassian.com/ex/confluence/cloud-1/wiki/api/v2/pages/42',
    );
    expect(url('JSM', '/rest/servicedeskapi/servicedesk')).toBe(
      'https://api.atlassian.com/ex/jira/cloud-1/rest/servicedeskapi/servicedesk',
    );
    expect(FORGE_REMOTE_API.base).toMatch(/^https:\/\/api\.atlassian\.com\//);
  });

  it('encodes query values so they cannot add parameters', () => {
    const url = forgeRemoteUrl(
      { product: 'JIRA', path: '/rest/api/3/search/jql', query: { jql: 'key = "A-1" & x=1' } },
      'cloud-1',
    );
    expect(url?.searchParams.get('jql')).toBe('key = "A-1" & x=1');
    expect([...(url?.searchParams.keys() ?? [])]).toEqual(['jql']);
  });

  it('refuses site IDs that could change the URL', () => {
    for (const cloudId of ['', 'evil.com/x', '../other', 'a?b', 'a#b', 'a@b', 'a%2Fb', 'a b']) {
      expect(forgeRemoteUrl({ product: 'JIRA', path: ISSUE_PATH }, cloudId)).toBeNull();
    }
    expect(forgeRemoteUrl({ product: 'JIRA', path: ISSUE_PATH }, 'x'.repeat(65))).toBeNull();
  });

  it('refuses paths that could leave the site base', () => {
    const paths = [
      '//evil.com/x',
      '/../../other/x',
      '/rest/%2e%2e/%2e%2e/x',
      '/rest/a%2Fb',
      '\\evil.com',
      '.evil.com/x',
      'rest/api/3',
      '/rest?x=1',
      '/rest#x',
      'https://evil.com/rest',
    ];
    for (const path of paths) {
      expect(forgeRemoteUrl({ product: 'JIRA', path }, 'cloud-1')).toBeNull();
    }
  });

  it('allows only HTTPS to api.atlassian.com on the default port without credentials', () => {
    const allowed = ['https://api.atlassian.com/ex/jira/c/x', 'https://API.Atlassian.com:443/x'];
    const denied = [
      'http://api.atlassian.com/x',
      'https://api.atlassian.com.evil.com/x',
      'https://api.atlassian.com./x',
      'https://evil.com/x',
      'https://site.atlassian.net/rest/api/3/issue/1',
      'https://user:pw@api.atlassian.com/x',
      'https://api.atlassian.com@evil.com/x',
      'https://api.atlassian.com:8443/x',
    ];
    expect(allowed.map((u) => isAllowedApiUrl(new URL(u)))).toEqual(allowed.map(() => true));
    expect(denied.map((u) => isAllowedApiUrl(new URL(u)))).toEqual(denied.map(() => false));
  });
});

describe('createForgeRemoteTransport (S15-DR-012, S15-DR-018)', () => {
  it('sends the user token for USER calls and the system token for APP calls', async () => {
    const env = setup([ok({ id: '10001' })]);
    const tokens = source({ USER: USER_TOKEN, APP: SYSTEM_TOKEN });
    await env.scope.run(tokens, async () => {
      await send(env, getIssue, 'USER');
      await send(env, getIssue, 'APP');
    });
    expect(env.fake.bearers()).toEqual([`Bearer ${USER_TOKEN}`, `Bearer ${SYSTEM_TOKEN}`]);
    expect(env.fake.calls[0]?.url).toBe(`https://api.atlassian.com/ex/jira/cloud-1${ISSUE_PATH}`);
  });

  it('never follows redirects and sends JSON bodies with the caller signal', async () => {
    const env = setup([ok({ id: '10002' })]);
    const controller = new AbortController();
    const write: TransportRequest = {
      product: 'JIRA',
      method: 'POST',
      path: '/rest/api/3/issue',
      body: { fields: { summary: 'CAPA follow-up' } },
    };
    await env.scope.run(source({ USER: USER_TOKEN }), () =>
      env.transport.send(write, { as: 'USER', ctx: userCtx, signal: controller.signal }),
    );
    const init = env.fake.calls[0]?.init;
    expect(init).toMatchObject({
      method: 'POST',
      redirect: 'manual',
      body: '{"fields":{"summary":"CAPA follow-up"}}',
      headers: {
        authorization: `Bearer ${USER_TOKEN}`,
        accept: 'application/json',
        'content-type': 'application/json',
      },
    });
    expect(init?.signal).toBe(controller.signal);
    expect(Object.keys(init?.headers ?? {}).sort()).toEqual([
      'accept',
      'authorization',
      'content-type',
    ]);
  });

  it('refuses before fetching when the URL or the token is missing', async () => {
    const env = setup([ok({})]);
    const elsewhere = contextFor(PRINCIPALS.USER, { cloudId: 'evil.com/x' });
    await env.scope.run(source({ USER: USER_TOKEN }, 'evil.com/x'), async () => {
      expect(await refusalOf(send(env, getIssue, 'USER', elsewhere))).toBe('HOST_NOT_ALLOWED');
    });
    await env.scope.run(source({ APP: SYSTEM_TOKEN }), async () => {
      expect(await refusalOf(send(env, getIssue, 'USER'))).toBe('NO_USER_TOKEN');
    });
    expect(await refusalOf(send(env, getIssue, 'APP'))).toBe('TOKEN_UNAVAILABLE');
    expect(env.fake.calls).toHaveLength(0);
  });

  it('classifies fetch failures without keeping the cause', async () => {
    const env = setup([fetchFails('ENOTFOUND'), fetchFails('ECONNRESET'), fetchFails()]);
    const failures: unknown[] = [];
    await env.scope.run(source({ USER: USER_TOKEN }), async () => {
      for (let i = 0; i < 3; i += 1) {
        failures.push(await send(env, getIssue, 'USER').catch((error: unknown) => error));
      }
    });
    expect(
      failures.map((e) => e instanceof TransportError && !(e instanceof TransportRefusal)),
    ).toEqual([true, true, true]);
    expect(failures.map((e) => (e as TransportError).phase)).toEqual([
      'NOT_SENT',
      'AFTER_SEND',
      'AFTER_SEND',
    ]);
    expect(failures.map((e) => (e as TransportError).cause)).toEqual([
      undefined,
      undefined,
      undefined,
    ]);
  });

  it('returns a 401 as is while its token is still usable and nothing fresher exists', async () => {
    const env = setup([status(401)]);
    const res = await env.scope.run(source({ USER: USER_TOKEN }), () =>
      send(env, getIssue, 'USER'),
    );
    expect(res.status).toBe(401);
    expect(env.fake.calls).toHaveLength(1);
  });

  it('does not swap the request token for an older lease after a 401', async () => {
    const env = setup([status(401), ok({})]);
    env.leases.grant({
      tenantId: TENANT,
      cloudId: 'cloud-1',
      value: LEASED_TOKEN,
      receivedAt: START,
    });
    const res = await env.scope.run(source({ APP: SYSTEM_TOKEN }), () =>
      send(env, getIssue, 'APP'),
    );
    expect(res.status).toBe(401);
    expect(env.fake.bearers()).toEqual([`Bearer ${SYSTEM_TOKEN}`]);
  });

  it('retries a 401 once with a fresher lease from a later kick, and only once', async () => {
    const lease = (env: ReturnType<typeof setup>, value: string, receivedAt: Instant) =>
      env.leases.grant({ tenantId: TENANT, cloudId: 'cloud-1', value, receivedAt });
    const env: ReturnType<typeof setup> = setup([
      () => {
        lease(env, FRESH_TOKEN, START);
        return Promise.resolve(response(401, null));
      },
      status(401),
      ok({}),
    ]);
    lease(env, LEASED_TOKEN, at(START_MS - MINUTE));
    const res = await send(env, getIssue, 'APP');
    expect(res.status).toBe(401);
    expect(env.fake.bearers()).toEqual([`Bearer ${LEASED_TOKEN}`, `Bearer ${FRESH_TOKEN}`]);
  });

  it('accepts the platform fetch', () => {
    const time = new ManualTime(START);
    const tokens = createTokenProvider({
      scope: new RequestTokenScope(),
      leases: new TokenLeaseStore(time),
      clock: time,
    });
    expect(createForgeRemoteTransport({ fetch, tokens, clock: time }).kind).toBe('FORGE_REMOTE');
  });
});

type Issue = { readonly id: string };
const issueSchema: ResponseSchema<Issue> = {
  safeParse(input) {
    const id = typeof input === 'object' && input !== null ? (input as { id?: unknown }).id : null;
    return typeof id === 'string' ? { success: true, data: { id } } : { success: false };
  },
};
const readIssue: UpstreamRequest<Issue> = {
  ...getIssue,
  operation: 'jira.getIssue',
  kind: 'READ',
  schema: issueSchema,
};
const createIssue: UpstreamRequest<Issue> = {
  product: 'JIRA',
  method: 'POST',
  path: '/rest/api/3/issue',
  body: { fields: { summary: 'CAPA follow-up' } },
  operation: 'jira.createIssue',
  kind: 'WRITE',
  schema: issueSchema,
};
const RULE = { connectionId: 'ixn_01JF0000000000000000000000', ruleKey: 'capa-issue' } as const;

describe('gateway pipeline over Forge Remote (S15 design §5.2, §5.4)', () => {
  function pipeline(replies: readonly FetchReply[]) {
    const env = setup(replies);
    const observed: unknown[] = [];
    const record = (signal: unknown): void => {
      observed.push(signal);
    };
    const hooks: GatewayHooks = {
      onRequest: record,
      onPolicyViolation: record,
      onRateLimited: record,
      onBreakerTransition: record,
    };
    const core = createGatewayCore({
      transport: env.transport,
      clock: env.time,
      scheduler: env.time,
      random: () => 0.5,
      hooks,
      policyFacts: () => Promise.resolve({ ruleCoversTarget: true }),
    });
    const run = <T>(
      tokens: RequestTokenSource | null,
      call: GatewayCall,
      request: UpstreamRequest<T>,
    ) => {
      const execute = () => core.execute(call, request);
      return env.time.run(tokens === null ? execute() : env.scope.run(tokens, execute));
    };
    const fail = async (...args: Parameters<typeof run>): Promise<GatewayError> => {
      try {
        await run(...args);
      } catch (error) {
        observed.push(error);
        if (error instanceof GatewayError) return error;
        throw error;
      }
      throw new Error('expected the call to fail');
    };
    return { ...env, core, observed, run, fail };
  }

  const callAs = (
    principal: Principal,
    operationClass: GatewayOperationClass,
    as: GatewayMode,
    extra: Partial<GatewayCall> = {},
  ): GatewayCall => ({ ctx: contextFor(principal), operationClass, as, ...extra });
  const userRead = callAs(PRINCIPALS.USER, 'DISPLAY_READ', 'USER');
  const jobRead = callAs(PRINCIPALS.SYSTEM_JOB, 'LINK_METADATA_SYNC', 'APP');
  const jobWrite = callAs(PRINCIPALS.SYSTEM_JOB, 'WORK_ITEM_WRITE', 'APP', { workItemRule: RULE });

  it('reads as the user with the request token', async () => {
    const gw = pipeline([ok({ id: '10001' })]);
    const result = await gw.run(source({ USER: USER_TOKEN }), userRead, readIssue);
    expect(result.value).toEqual({ id: '10001' });
    expect(result.meta).toMatchObject({ principalUsed: 'USER', transport: 'FORGE_REMOTE' });
    expect(gw.fake.bearers()).toEqual([`Bearer ${USER_TOKEN}`]);
  });

  it('fails a call without a user token with UNAUTHENTICATED and never as the app (E-01)', async () => {
    const gw = pipeline([ok({ id: '10001' })]);
    gw.leases.grant({
      tenantId: TENANT,
      cloudId: 'cloud-1',
      value: LEASED_TOKEN,
      receivedAt: START,
    });
    const noUserToken = {
      ...userRead,
      ctx: contextFor(PRINCIPALS.USER, { tokens: { user: false, app: true } }),
    };
    // The context says no user token: the policy refuses before the transport.
    expect(await gw.fail(source({ APP: SYSTEM_TOKEN }), noUserToken, readIssue)).toMatchObject({
      code: 'UNAUTHENTICATED',
      detail: { policyReason: 'NO_USER_TOKEN' },
    });
    // The context claims one but the request scope has none: the transport refuses.
    expect(await gw.fail(source({ APP: SYSTEM_TOKEN }), userRead, readIssue)).toMatchObject({
      code: 'UNAUTHENTICATED',
      retryable: false,
      detail: { row: 'NO_USER_TOKEN', health: 'NONE' },
    });
    expect(await gw.fail(null, userRead, readIssue)).toMatchObject({ code: 'UNAUTHENTICATED' });
    expect(gw.fake.calls).toHaveLength(0);
    expect(gw.core.breaker.state(`${TENANT}|JIRA`)).toBe('CLOSED');
  });

  it('runs APP jobs only while a lease is valid (S15-DR-059)', async () => {
    const gw = pipeline([ok({ id: '10001' })]);
    expect(await gw.fail(null, jobRead, readIssue)).toMatchObject({
      code: 'SOURCE_UNAVAILABLE',
      retryable: true,
      detail: { row: 'TOKEN_UNAVAILABLE' },
    });
    const write = await gw.fail(null, jobWrite, createIssue);
    expect(write).toMatchObject({
      detail: { row: 'TOKEN_UNAVAILABLE', writeOutcome: 'FAILED_RETRYABLE' },
    });
    expect(gw.fake.calls).toHaveLength(0);

    gw.leases.grant({
      tenantId: TENANT,
      cloudId: 'cloud-1',
      value: LEASED_TOKEN,
      receivedAt: START,
    });
    await expect(gw.run(null, jobRead, readIssue)).resolves.toMatchObject({
      value: { id: '10001' },
    });
    expect(gw.fake.bearers()).toEqual([`Bearer ${LEASED_TOKEN}`]);
  });

  describe('a token that expires mid-request', () => {
    /** A lease ending 10 s from now; the upstream answers 401 after 15 s. */
    function expiring(afterExpiry: FetchReply, onExpiry: () => void = () => undefined) {
      const gw = pipeline([]);
      gw.leases.grant({
        tenantId: TENANT,
        cloudId: 'cloud-1',
        value: LEASED_TOKEN,
        receivedAt: at(START_MS + 10_000 - 9 * MINUTE),
      });
      const replies: FetchReply[] = [
        () =>
          new Promise((resolve) => {
            gw.time.schedule(() => {
              onExpiry();
              resolve(response(401, null));
            }, 15_000);
          }),
        afterExpiry,
      ];
      const fake = new FakeFetch(replies);
      const transport = createForgeRemoteTransport({
        fetch: fake.fetch,
        tokens: gw.tokens,
        clock: gw.time,
      });
      const core = createGatewayCore({
        transport,
        clock: gw.time,
        scheduler: gw.time,
        random: () => 0.5,
        policyFacts: () => Promise.resolve({ ruleCoversTarget: true }),
      });
      return { ...gw, fake, core };
    }

    it('is SOURCE_UNAVAILABLE without a fresher token in scope', async () => {
      const gw = expiring(ok({ id: 'never' }));
      const failure = await gw.time
        .run(gw.core.execute(jobRead, readIssue))
        .catch((e: unknown) => e);
      expect(failure).toMatchObject({
        code: 'SOURCE_UNAVAILABLE',
        retryable: true,
        detail: { row: 'TOKEN_UNAVAILABLE' },
      });
      expect(gw.fake.calls).toHaveLength(1);
    });

    it('leaves a write retryable, never unknown', async () => {
      const gw = expiring(ok({ id: 'never' }));
      const failure = await gw.time
        .run(gw.core.execute(jobWrite, createIssue))
        .catch((e: unknown) => e);
      expect(failure).toMatchObject({ detail: { writeOutcome: 'FAILED_RETRYABLE' } });
    });

    it('is retried once with a fresher token delivered meanwhile', async () => {
      const gw = expiring(ok({ id: '10001' }), () => {
        gw.leases.grant({
          tenantId: TENANT,
          cloudId: 'cloud-1',
          value: FRESH_TOKEN,
          receivedAt: gw.time.now(),
        });
      });
      const result = await gw.time.run(gw.core.execute(jobRead, readIssue));
      expect(result.value).toEqual({ id: '10001' });
      expect(gw.fake.bearers()).toEqual([`Bearer ${LEASED_TOKEN}`, `Bearer ${FRESH_TOKEN}`]);
    });
  });

  it('never leaks a token value into signals, results or errors after full requests', async () => {
    const gw = pipeline([
      ok({ id: '10001' }),
      status(401),
      status(500),
      fetchFails('ECONNRESET'),
      fetchFails('ENOTFOUND'),
      status(403),
      ok({ id: '10002' }),
    ]);
    gw.leases.grant({
      tenantId: TENANT,
      cloudId: 'cloud-1',
      value: LEASED_TOKEN,
      receivedAt: START,
    });
    const both = source({ USER: USER_TOKEN, APP: SYSTEM_TOKEN });
    const outcomes: unknown[] = [];
    const attempt = async (...args: Parameters<typeof gw.run>) => {
      try {
        outcomes.push(await gw.run(...args));
      } catch (error) {
        outcomes.push(error);
      }
    };
    await attempt(both, userRead, readIssue);
    await attempt(both, userRead, readIssue);
    await attempt(both, userRead, readIssue);
    await attempt(both, userRead, readIssue);
    await attempt(null, jobRead, readIssue);
    await attempt(null, jobWrite, createIssue);
    await attempt(source({ APP: SYSTEM_TOKEN }), userRead, readIssue);

    // Positive control: the tokens really went out, as Authorization headers only.
    expect(new Set(gw.fake.bearers())).toEqual(
      new Set([`Bearer ${USER_TOKEN}`, `Bearer ${LEASED_TOKEN}`]),
    );
    const everything = [...gw.observed, ...outcomes];
    const dumps = [
      JSON.stringify(everything),
      inspect(everything, { depth: Number.POSITIVE_INFINITY, showHidden: true }),
      ...everything.map(String),
      ...everything.map((e) => (e instanceof Error ? (e.stack ?? '') : '')),
      inspect([gw.transport, gw.tokens, gw.leases, gw.scope], { depth: 10, showHidden: true }),
    ].join('\n');
    expect(outcomes.filter((o) => o instanceof GatewayError).length).toBeGreaterThan(3);
    for (const canary of CANARIES) expect(dumps).not.toContain(canary);
    expect(dumps).not.toContain('upstream text');
  });
});
