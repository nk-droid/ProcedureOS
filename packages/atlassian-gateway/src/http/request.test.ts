import { describe, expect, it } from 'vitest';
import type { Instant, Principal } from '@procedureos/contracts';
import { PRINCIPALS, contextFor } from '../testing/context.js';
import { ManualTime } from '../testing/manual-time.js';
import {
  ScriptedTransport,
  connectRefused,
  hang,
  json,
  respond,
  socketReset,
} from '../../test/support/scripted-transport.js';
import type { Reply } from '../../test/support/scripted-transport.js';
import { meteredStream } from '../../test/support/streams.js';
import type { GatewayCall } from '../call.js';
import { GatewayError, SampleWorkspaceCallError } from '../errors/gateway-error.js';
import type {
  BreakerTransitionSignal,
  GatewayHooks,
  GatewayRequestSignal,
  PolicyViolationSignal,
  RateLimitedSignal,
} from '../hooks.js';
import type { GatewayOperationClass } from '../policy/operation-class.js';
import type { ResponseSchema } from './json-body.js';
import { createGatewayCore, isSafeRelativePath } from './request.js';
import type { GatewayCoreOptions, UpstreamRequest } from './request.js';
import { SIZE_CAPS } from './size-guard.js';

type Issue = { readonly id: string; readonly key: string };

const issueSchema: ResponseSchema<Issue> = {
  safeParse(input) {
    if (typeof input !== 'object' || input === null) return { success: false };
    const record = input as Record<string, unknown>;
    const { id, key } = { id: record['id'], key: record['key'] };
    return typeof id === 'string' && typeof key === 'string'
      ? { success: true, data: { id, key } }
      : { success: false };
  },
};

const ISSUE = { id: '10001', key: 'QA-1', fields: { summary: 'ignored' } };

const readIssue: UpstreamRequest<Issue> = {
  product: 'JIRA',
  method: 'GET',
  path: '/rest/api/3/issue/10001',
  query: { fields: 'status' },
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

const callAs = (
  principal: Principal,
  operationClass: GatewayOperationClass,
  as: 'USER' | 'APP',
  extra: Partial<GatewayCall> = {},
): GatewayCall => ({ ctx: contextFor(principal), operationClass, as, ...extra });

/** Interactive: a user on the global page. */
const userRead = callAs(PRINCIPALS.USER, 'DISPLAY_READ', 'USER');
/** Job: a worker syncing link metadata as the app. */
const jobRead = callAs(PRINCIPALS.SYSTEM_JOB, 'LINK_METADATA_SYNC', 'APP');
const jobWrite = callAs(PRINCIPALS.SYSTEM_JOB, 'WORK_ITEM_WRITE', 'APP', { workItemRule: RULE });
const userWrite = callAs(PRINCIPALS.USER, 'WORK_ITEM_WRITE', 'USER');

function setup(replies: readonly Reply[], options: Partial<GatewayCoreOptions> = {}) {
  const time = new ManualTime();
  const transport = new ScriptedTransport(time, replies);
  const requests: GatewayRequestSignal[] = [];
  const violations: PolicyViolationSignal[] = [];
  const rateLimited: RateLimitedSignal[] = [];
  const breaker: BreakerTransitionSignal[] = [];
  const hooks: GatewayHooks = {
    onRequest: (s) => requests.push(s),
    onPolicyViolation: (s) => violations.push(s),
    onRateLimited: (s) => rateLimited.push(s),
    onBreakerTransition: (s) => breaker.push(s),
  };
  const core = createGatewayCore({
    transport,
    clock: time,
    scheduler: time,
    random: () => 0.5,
    hooks,
    policyFacts: () =>
      Promise.resolve({ registerScopeApproved: true, ruleCoversTarget: true, optIn: true }),
    ...options,
  });
  const run = <T>(call: GatewayCall, request: UpstreamRequest<T>) =>
    time.run(core.execute(call, request));
  const fail = (call: GatewayCall, request: UpstreamRequest<unknown>) =>
    run(call, request).then(
      () => {
        throw new Error('expected the call to fail');
      },
      (error: unknown) => error as GatewayError,
    );
  return {
    time,
    transport,
    core,
    run,
    fail,
    signals: { requests, violations, rateLimited, breaker },
  };
}

describe('request pipeline: sample workspaces (judge path A2)', () => {
  it('refuses every call made with a sample-workspace context before any I/O', async () => {
    const { fail, transport, signals } = setup([json(200, ISSUE)]);
    const sample = (call: GatewayCall): GatewayCall => ({
      ...call,
      ctx: { ...call.ctx, workspace: 'SAMPLE', operator: { accountId: '557058:operator' } },
    });
    for (const [call, request] of [
      [userRead, readIssue],
      [jobRead, readIssue],
      [userWrite, createIssue],
    ] as const) {
      const error = await fail(sample(call), request);
      expect(error).toBeInstanceOf(SampleWorkspaceCallError);
      expect(error.code).toBe('INTERNAL_ERROR');
    }
    expect(transport.calls).toEqual([]);
    expect(signals.requests).toEqual([]);
  });
});

describe('request pipeline: success and meta (S15-DR-028)', () => {
  it('returns the parsed value with retrievedAt, principal, transport, duration and access context', async () => {
    const { run, transport, signals } = setup([json(200, ISSUE, { 'x-arequestid': 'abc-123' })]);
    const result = await run(userRead, readIssue);
    expect(result).toEqual({
      value: { id: '10001', key: 'QA-1' },
      meta: {
        retrievedAt: '2026-12-10T12:00:00.000Z',
        principalUsed: 'USER',
        transport: 'FORGE_REMOTE',
        durationMs: 0,
        accessContext: 'INVOKING_USER',
      },
    });
    expect(transport.calls).toEqual([
      {
        request: {
          product: 'JIRA',
          method: 'GET',
          path: '/rest/api/3/issue/10001',
          query: { fields: 'status' },
        },
        as: 'USER',
        atMs: Date.parse('2026-12-10T12:00:00.000Z'),
      },
    ]);
    expect(signals.requests).toEqual([
      expect.objectContaining({
        event: 'gateway.request',
        operation: 'jira.getIssue',
        operationClass: 'DISPLAY_READ',
        as: 'USER',
        attempt: 0,
        outcome: 'ok',
        row: 'OK',
        httpStatus: 200,
        health: 'SUCCESS',
        upstreamRequestId: 'abc-123',
      }),
    ]);
  });

  it('tags background app reads with APP_SERVICE_PRINCIPAL (S15-AC-005)', async () => {
    const call = callAs(PRINCIPALS.SYSTEM_JOB, 'CONTEXT_REFRESH_BACKGROUND', 'APP', {
      registerScope: {
        contractRef: 'context:quality-register@1.0.0',
        scopeKey: 'ncr-open',
        queryFingerprint: 'sha256:abc',
      },
    });
    const { run } = setup([json(200, ISSUE)]);
    const result = await run(call, readIssue);
    expect(result.meta).toMatchObject({
      principalUsed: 'APP',
      accessContext: 'APP_SERVICE_PRINCIPAL',
    });

    const denied = setup([json(200, ISSUE)], {
      policyFacts: () => Promise.resolve({ registerScopeApproved: false }),
    });
    const error = await denied.fail(call, readIssue);
    expect(error.code).toBe('FORBIDDEN');
    expect(denied.transport.calls).toHaveLength(0);
  });
});

describe('request pipeline: policy before I/O', () => {
  it('rejects an APP display read before the transport is called (S15-AC-003)', async () => {
    const { fail, transport, signals } = setup([json(200, ISSUE)]);
    const error = await fail(callAs(PRINCIPALS.APP, 'DISPLAY_READ', 'APP'), readIssue);
    expect(error).toBeInstanceOf(GatewayError);
    expect(error.code).toBe('FORBIDDEN');
    expect(transport.calls).toHaveLength(0);
    expect(signals.requests).toHaveLength(0);
    expect(signals.violations).toEqual([
      expect.objectContaining({ event: 'gateway.policy_violation', principalType: 'APP' }),
    ]);
  });

  it('rejects agents importing sources or writing work items (S15-AC-004)', async () => {
    const agent = PRINCIPALS.AGENT_ON_BEHALF_OF_USER;
    const { fail, transport } = setup([json(200, ISSUE)]);
    const errors = [
      await fail(callAs(agent, 'SOURCE_IMPORT', 'USER'), readIssue),
      await fail(callAs(agent, 'WORK_ITEM_WRITE', 'USER'), createIssue),
      await fail(callAs(agent, 'WORK_ITEM_WRITE', 'APP', { workItemRule: RULE }), createIssue),
    ];
    expect(errors.map((e) => e.code)).toEqual(['FORBIDDEN', 'FORBIDDEN', 'FORBIDDEN']);
    expect(transport.calls).toHaveLength(0);
  });

  it('refuses a path no template produces, before any I/O', async () => {
    const { fail, transport } = setup([json(200, ISSUE)]);
    const error = await fail(userRead, { ...readIssue, path: '/rest/api/3/issue/%2e%2e/admin' });
    expect(error.code).toBe('INTERNAL_ERROR');
    expect(transport.calls).toHaveLength(0);
  });

  it('accepts template paths and rejects traversal, URLs and encoded separators', () => {
    expect(
      [
        '/rest/api/3/issue/10001',
        '/rest/api/3/search/jql',
        '/wiki/api/v2/pages/123/versions',
        '/rest/api/3/issue/QA-1/properties/procedureos',
      ].map(isSafeRelativePath),
    ).toEqual([true, true, true, true]);
    expect(
      [
        'rest/api/3/issue',
        'https://evil.example/x',
        '//evil.example/x',
        '/rest/../admin',
        '/rest/%2e%2e/admin',
        '/rest/a%2fb',
        '/rest/a%5cb',
        '/rest/%zz',
        '/rest/a b',
        '/rest?x=1',
      ].map(isSafeRelativePath),
    ).toEqual(new Array<boolean>(10).fill(false));
  });
});

describe('request pipeline: Retry-After and inline retries (S15-AC-006, S15-DR-021)', () => {
  it('retries an interactive read after Retry-After: 2 and succeeds', async () => {
    const { run, transport } = setup([
      respond(429, null, { 'retry-after': '2' }),
      json(200, ISSUE),
    ]);
    const result = await run(userRead, readIssue);
    expect(result.value.key).toBe('QA-1');
    const [first, second] = transport.calls;
    expect(second!.atMs - first!.atMs).toBeGreaterThanOrEqual(2_000);
    expect(result.meta.durationMs).toBeGreaterThanOrEqual(2_000);
  });

  it('fails fast with RATE_LIMITED and retryAfter=30 when Retry-After: 30', async () => {
    const { fail, transport, signals } = setup([respond(429, null, { 'retry-after': '30' })]);
    const error = await fail(userRead, readIssue);
    expect(error).toMatchObject({ code: 'RATE_LIMITED', retryAfterSeconds: 30, retryable: true });
    expect(transport.calls).toHaveLength(1);
    expect(signals.rateLimited).toEqual([expect.objectContaining({ source: 'upstream' })]);
  });

  it('honors Retry-After given as an HTTP-date', async () => {
    const { run, transport } = setup([
      respond(429, null, { 'retry-after': 'Thu, 10 Dec 2026 12:00:03 GMT' }),
      json(200, ISSUE),
    ]);
    await run(userRead, readIssue);
    expect(transport.calls[1]!.atMs - transport.calls[0]!.atMs).toBe(3_000);
  });

  it('ignores a garbage or negative Retry-After and falls back to full jitter', async () => {
    for (const header of ['-5', 'soon']) {
      const { run, transport } = setup([
        respond(429, null, { 'retry-after': header }),
        json(200, ISSUE),
      ]);
      await run(userRead, readIssue);
      // random 0.5 × 250 ms ceiling for attempt 0.
      expect(transport.calls[1]!.atMs - transport.calls[0]!.atMs).toBe(125);
    }
  });

  it('retries 503 at most twice, then fails', async () => {
    const { fail, transport, signals } = setup([respond(503)]);
    const error = await fail(userRead, readIssue);
    expect(error).toMatchObject({ code: 'SOURCE_UNAVAILABLE', retryable: true });
    expect(transport.calls).toHaveLength(3);
    expect(signals.requests.map((s) => s.attempt)).toEqual([0, 1, 2]);
  });

  it('recovers when a retry succeeds', async () => {
    const { run } = setup([respond(502), connectRefused, json(200, ISSUE)]);
    await expect(run(userRead, readIssue)).resolves.toMatchObject({ value: { id: '10001' } });
  });

  it('does not retry a 500 inline', async () => {
    const { fail, transport } = setup([respond(500), json(200, ISSUE)]);
    expect((await fail(userRead, readIssue)).code).toBe('SOURCE_UNAVAILABLE');
    expect(transport.calls).toHaveLength(1);
  });

  it('never retries jobs or writes inline', async () => {
    const job = setup([respond(503), json(200, ISSUE)]);
    expect((await job.fail(jobRead, readIssue)).code).toBe('SOURCE_UNAVAILABLE');
    expect(job.transport.calls).toHaveLength(1);

    const write = setup([respond(503), json(200, ISSUE)]);
    expect(await write.fail(userWrite, createIssue)).toMatchObject({
      code: 'SOURCE_UNAVAILABLE',
      detail: { writeOutcome: 'FAILED_RETRYABLE' },
    });
    expect(write.transport.calls).toHaveLength(1);
  });
});

describe('request pipeline: deadlines and timeouts', () => {
  it('times an interactive read out within its 10 s budget', async () => {
    const { fail, transport, time } = setup([hang]);
    const startedMs = time.ms;
    const error = await fail(userRead, readIssue);
    expect(error.code).toBe('SOURCE_UNAVAILABLE');
    expect(time.ms - startedMs).toBeLessThanOrEqual(10_000);
    expect(transport.calls.length).toBeGreaterThanOrEqual(2);
    expect(transport.calls[0]!.atMs - startedMs).toBe(0);
    expect(transport.calls[1]!.atMs - startedMs).toBe(8_000 + 125);
  });

  it('honors an earlier caller deadline', async () => {
    const { fail, time } = setup([hang]);
    const startedMs = time.ms;
    const deadlineAt = new Date(startedMs + 1_000).toISOString() as Instant;
    await fail({ ...userRead, deadlineAt }, readIssue);
    expect(time.ms - startedMs).toBe(1_000);
  });

  it('sends nothing when the deadline has already passed', async () => {
    const { fail, transport, time } = setup([json(200, ISSUE)]);
    const deadlineAt = new Date(time.ms - 1).toISOString() as Instant;
    expect(await fail({ ...userRead, deadlineAt }, readIssue)).toMatchObject({
      code: 'SOURCE_UNAVAILABLE',
      detail: { row: 'DEADLINE_NOT_SENT' },
    });
    expect(transport.calls).toHaveLength(0);
  });
});

describe('request pipeline: write outcomes (design §5.3 write column)', () => {
  const cases: readonly (readonly [string, Reply, string, string])[] = [
    ['2xx valid', json(201, ISSUE), 'ok', 'SUCCEEDED'],
    ['2xx schema-invalid', json(200, { unexpected: true }), 'EXTERNAL_RESULT_UNKNOWN', 'UNKNOWN'],
    ['2xx not JSON', respond(200, '<html>'), 'EXTERNAL_RESULT_UNKNOWN', 'UNKNOWN'],
    ['500', respond(500), 'EXTERNAL_RESULT_UNKNOWN', 'UNKNOWN'],
    ['timeout after send', hang, 'EXTERNAL_RESULT_UNKNOWN', 'UNKNOWN'],
    ['reset after send', socketReset, 'EXTERNAL_RESULT_UNKNOWN', 'UNKNOWN'],
    ['connect refused', connectRefused, 'SOURCE_UNAVAILABLE', 'FAILED_RETRYABLE'],
    ['429', respond(429, null, { 'retry-after': '7' }), 'RATE_LIMITED', 'FAILED_RETRYABLE'],
    ['403', respond(403), 'SOURCE_ACCESS_DENIED', 'FAILED_PERMANENT'],
  ];

  it.each(cases)('maps %s', async (_label, reply, code, writeOutcome) => {
    const { core, time, transport } = setup([reply]);
    const outcome = await time.run(
      core.execute(jobWrite, createIssue).then(
        () => ({ code: 'ok', writeOutcome: 'SUCCEEDED' }),
        (error: unknown) => {
          const e = error as GatewayError;
          return { code: e.code, writeOutcome: e.detail.writeOutcome };
        },
      ),
    );
    expect(outcome).toEqual({ code, writeOutcome });
    expect(transport.calls).toHaveLength(1);
  });

  it('treats a schema that throws as an invalid body, so the write is UNKNOWN', async () => {
    const throwing: ResponseSchema<Issue> = {
      safeParse: () => {
        throw new Error('refinement failed');
      },
    };
    const { fail } = setup([json(201, ISSUE)]);
    const error = await fail(jobWrite, { ...createIssue, schema: throwing });
    expect(error).toMatchObject({
      code: 'EXTERNAL_RESULT_UNKNOWN',
      detail: { writeOutcome: 'UNKNOWN' },
    });
  });

  it('times a job write out after 20 s as UNKNOWN', async () => {
    const { fail, time } = setup([hang]);
    const startedMs = time.ms;
    expect((await fail(jobWrite, createIssue)).detail.writeOutcome).toBe('UNKNOWN');
    expect(time.ms - startedMs).toBe(20_000);
  });
});

describe('request pipeline: size guard (S15-AC-009)', () => {
  const getPage: UpstreamRequest<Issue> = {
    ...readIssue,
    product: 'CONFLUENCE',
    path: '/wiki/api/v2/pages/123',
    operation: 'confluence.getPage',
    sizeCapBytes: SIZE_CAPS.CONFLUENCE_PAGE_BODY,
  };

  it('aborts a 6 MiB page body at 5 MiB with SOURCE_RESPONSE_TOO_LARGE', async () => {
    const { stream, stats } = meteredStream(6 * 1024 * 1024);
    const { fail, transport } = setup([respond(200, stream)]);
    expect(await fail(userRead, getPage)).toMatchObject({
      code: 'SOURCE_RESPONSE_TOO_LARGE',
      retryable: false,
    });
    expect(stats.cancelled).toBe(true);
    expect(stats.pulledBytes).toBeLessThanOrEqual(5 * 1024 * 1024 + 64 * 1024);
    expect(transport.calls).toHaveLength(1);
  });

  it('refuses a declared Content-Length over the cap without reading', async () => {
    const { stream, stats } = meteredStream(3 * 1024 * 1024);
    const { fail } = setup([respond(200, stream, { 'content-length': String(3 * 1024 * 1024) })]);
    expect((await fail(userRead, readIssue)).code).toBe('SOURCE_RESPONSE_TOO_LARGE');
    expect(stats.pulledBytes).toBe(0);
  });

  it('never lets a request raise its cap above 5 MiB', async () => {
    const { stream } = meteredStream(6 * 1024 * 1024);
    const { fail } = setup([respond(200, stream)]);
    const error = await fail(userRead, { ...getPage, sizeCapBytes: 100 * 1024 * 1024 });
    expect(error.code).toBe('SOURCE_RESPONSE_TOO_LARGE');
  });
});

describe('request pipeline: circuit breaker per (tenant, product)', () => {
  it('fails fast after 5 failures and probes again after 30 s', async () => {
    const { fail, run, transport, time, signals } = setup([
      respond(503),
      respond(503),
      respond(503),
      respond(503),
      respond(503),
      json(200, ISSUE),
    ]);
    for (let i = 0; i < 5; i += 1) await fail(jobRead, readIssue);
    expect(await fail(jobRead, readIssue)).toMatchObject({
      code: 'SOURCE_UNAVAILABLE',
      detail: { row: 'NOT_PROCESSED' },
    });
    expect(transport.calls).toHaveLength(5);

    const confluence = await run(jobRead, { ...readIssue, product: 'CONFLUENCE' });
    expect(confluence.value.id).toBe('10001');

    await time.advance(30_000);
    await expect(run(jobRead, readIssue)).resolves.toMatchObject({ value: { id: '10001' } });
    expect(signals.breaker.map((s) => `${s.product} ${s.from}->${s.to}`)).toEqual([
      'JIRA CLOSED->OPEN',
      'JIRA OPEN->HALF_OPEN',
      'JIRA HALF_OPEN->CLOSED',
    ]);
  });
});

describe('request pipeline: local rate limiting (S15-DR-023)', () => {
  it('waits for the tenant bucket when the wait fits the budget', async () => {
    const { run, transport } = setup([json(200, ISSUE)], {
      config: { rateLimit: { ratePerSecond: 1, burst: 1 } },
    });
    await run(userRead, readIssue);
    await run(userRead, readIssue);
    expect(transport.calls[1]!.atMs - transport.calls[0]!.atMs).toBe(1_000);
  });

  it('fails with RATE_LIMITED, sending nothing, when the wait exceeds the budget', async () => {
    const { run, fail, transport, signals } = setup([json(200, ISSUE)], {
      config: { rateLimit: { ratePerSecond: 0.05, burst: 1 } },
    });
    await run(userRead, readIssue);
    expect(await fail(userRead, readIssue)).toMatchObject({
      code: 'RATE_LIMITED',
      retryAfterSeconds: 20,
      detail: { row: 'LOCAL_RATE_LIMIT' },
    });
    expect(transport.calls).toHaveLength(1);
    expect(signals.rateLimited).toEqual([expect.objectContaining({ source: 'local' })]);
  });

  it('queues behind the concurrency cap and gives up at the deadline', async () => {
    const { core, time, transport } = setup([hang], { config: { maxConcurrency: 1 } });
    const results = await time.run(
      Promise.allSettled([core.execute(jobRead, readIssue), core.execute(userRead, readIssue)]),
    );
    const codes = results.map((r) =>
      r.status === 'rejected' ? (r.reason as GatewayError).code : 'ok',
    );
    expect(codes).toEqual(['SOURCE_UNAVAILABLE', 'RATE_LIMITED']);
    expect(transport.calls).toHaveLength(1);
    expect(core.concurrency.active).toBe(0);
  });
});

describe('request pipeline: no upstream text in any message (S15-AC-008)', () => {
  const CANARY = 'UPSTREAM-SECRET-7f3a';
  const body = JSON.stringify({ errorMessages: [`${CANARY} project QA is restricted`] });

  it.each([200, 400, 401, 403, 404, 409, 413, 429, 500, 502, 503, 504])(
    'status %d',
    async (status) => {
      const { fail, signals } = setup([respond(status, body, { 'retry-after': '1' })]);
      const error = await fail(jobRead, readIssue);
      const surfaced = JSON.stringify({
        message: error.message,
        messageKey: error.messageKey,
        detail: error.detail,
        stack: error.stack,
        signals,
      });
      expect(surfaced).not.toContain(CANARY);
      expect(surfaced).not.toContain('restricted');
    },
  );

  it('does not read error bodies at all', async () => {
    const { stream, stats } = meteredStream(1024);
    const { fail } = setup([respond(404, stream)]);
    expect((await fail(userRead, readIssue)).code).toBe('NOT_FOUND');
    expect(stats.pulledBytes).toBe(0);
    expect(stats.cancelled).toBe(true);
  });

  it('keeps only a well-formed upstream request ID', async () => {
    const good = setup([respond(404, null, { 'x-arequestid': 'a1b2-c3' })]);
    expect((await good.fail(userRead, readIssue)).detail.upstreamRequestId).toBe('a1b2-c3');
    const bad = setup([respond(404, null, { 'x-arequestid': `<script>${CANARY}` })]);
    expect((await bad.fail(userRead, readIssue)).detail.upstreamRequestId).toBeUndefined();
  });
});

describe('request pipeline: hooks', () => {
  it('keeps working when every hook throws', async () => {
    const throwing = () => {
      throw new Error('sink down');
    };
    const { run, fail } = setup([json(200, ISSUE)], {
      hooks: {
        onRequest: throwing,
        onPolicyViolation: throwing,
        onRateLimited: throwing,
        onBreakerTransition: throwing,
      },
    });
    await expect(run(userRead, readIssue)).resolves.toMatchObject({ value: { id: '10001' } });
    expect((await fail(callAs(PRINCIPALS.APP, 'DISPLAY_READ', 'APP'), readIssue)).code).toBe(
      'FORBIDDEN',
    );
  });
});
