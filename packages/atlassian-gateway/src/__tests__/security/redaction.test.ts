import { inspect } from 'node:util';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { FetchReply } from '../../../test/support/fake-fetch.js';
import {
  SYSTEM_TOKEN,
  USER_TOKEN,
  reply,
  securityGateway,
} from '../../../test/support/security.js';
import type { SecurityGateway } from '../../../test/support/security.js';
import { buildCql, cql } from '../../cql/builder.js';
import type { GatewayHooks } from '../../hooks.js';
import { jql } from '../../jql/builder.js';
import { PRINCIPALS, contextFor } from '../../testing/context.js';
import { PAGE_ID, v2Version } from '../../testing/fixtures/confluence.js';
import { issueJson } from '../../testing/fixtures/jira.js';
import { response, textStream } from '../../testing/responses.js';

/**
 * T15-033, S15-DR-028, NFR-SEC-006: no token and no query-string value appears in any hook signal,
 * any error (message, stack, cause chain, own properties) or anything written to the console or
 * standard streams, whatever the upstream does: success, paging, 4xx and 5xx with bodies that echo
 * the request, rate limiting, breaker trips, network failures whose messages carry the URL and
 * headers, timeouts, oversized and malformed bodies, and policy refusals.
 */

const JQL_VALUE = 'canary-jql-Vb31';
const CQL_VALUE = 'canary-cql-Nm72';
const GROUP_QUERY = 'canary-groups-Pz55';
const PROJECT_QUERY = 'canary-projects-Hd08';
const PAGE_TOKEN = 'canary-pagetoken-Lk47';
const CURSOR = 'canary-cursor-Qw19';

const CANARIES = [
  USER_TOKEN,
  SYSTEM_TOKEN,
  JQL_VALUE,
  CQL_VALUE,
  GROUP_QUERY,
  PROJECT_QUERY,
  PAGE_TOKEN,
  CURSOR,
];

/** Strings that must not appear either: credentials and request URLs in any form. */
const FORBIDDEN = [...CANARIES, 'Bearer', 'api.atlassian.com', 'authorization'];

/** An upstream body that echoes everything the request carried. */
const ECHO = {
  errorMessages: [`Bad query ${JQL_VALUE} near ${CQL_VALUE}`, `Bearer ${USER_TOKEN}`],
  errors: { query: GROUP_QUERY, project: PROJECT_QUERY, cursor: CURSOR, token: SYSTEM_TOKEN },
};

const echo =
  (status: number, headers: Record<string, string> = {}): FetchReply =>
  (url, init) =>
    Promise.resolve(
      response(
        status,
        JSON.stringify({ ...ECHO, url, headers: init.headers, body: init.body ?? null }),
        { 'content-type': 'application/json', ...headers },
      ),
    );

/** A network failure whose message and cause carry the URL and headers, as undici's can. */
const networkFailure =
  (code: string): FetchReply =>
  (url, init) =>
    Promise.reject(
      new TypeError(`fetch failed for ${url}`, {
        cause: Object.assign(
          new Error(`${code} ${url} ${JSON.stringify(init.headers)} ${init.body ?? ''}`),
          { code, url, headers: init.headers },
        ),
      }),
    );

/** Never answers; rejects with the URL once the gateway aborts. */
const hang: FetchReply = (url, init) =>
  new Promise((_resolve, reject) => {
    init.signal.addEventListener('abort', () => {
      reject(new DOMException(`aborted ${url} ${JSON.stringify(init.headers)}`, 'AbortError'));
    });
  });

type Captured = {
  readonly signals: unknown[];
  readonly errors: unknown[];
  readonly hooks: Set<keyof GatewayHooks>;
};

function capturingHooks(captured: Captured): GatewayHooks {
  const record =
    (name: keyof GatewayHooks) =>
    (signal: unknown): void => {
      captured.hooks.add(name);
      captured.signals.push(signal);
    };
  return {
    onPolicyViolation: record('onPolicyViolation'),
    onRequest: record('onRequest'),
    onRateLimited: record('onRateLimited'),
    onBreakerTransition: record('onBreakerTransition'),
  };
}

/** Everything an error exposes: message, stack, own properties and the whole cause chain. */
function exposed(value: unknown): string {
  const parts: string[] = [inspect(value, { depth: Infinity, showHidden: true })];
  try {
    parts.push(JSON.stringify(value));
  } catch {
    // Not serializable: inspect already covered it.
  }
  let current: unknown = value;
  for (let depth = 0; depth < 10 && current instanceof Error; depth += 1) {
    parts.push(current.message, current.stack ?? '', String(current));
    current = current.cause;
  }
  return parts.join('\n');
}

const written: string[] = [];

beforeEach(() => {
  written.length = 0;
  const capture = (...args: unknown[]): void => {
    written.push(args.map((arg) => exposed(arg)).join(' '));
  };
  for (const method of ['log', 'info', 'warn', 'error', 'debug', 'trace'] as const) {
    vi.spyOn(console, method).mockImplementation(capture);
  }
  const stream = (chunk: unknown): boolean => {
    written.push(String(chunk));
    return true;
  };
  vi.spyOn(process.stdout, 'write').mockImplementation(stream);
  vi.spyOn(process.stderr, 'write').mockImplementation(stream);
});

afterEach(() => {
  vi.restoreAllMocks();
});

async function scenario(
  replies: readonly FetchReply[],
  calls: (g: SecurityGateway) => readonly (() => Promise<unknown>)[],
): Promise<Captured> {
  const captured: Captured = { signals: [], errors: [], hooks: new Set() };
  const g = securityGateway({ replies, hooks: capturingHooks(captured) });
  for (const call of calls(g)) {
    try {
      await g.run(call);
    } catch (error) {
      captured.errors.push(error);
    }
  }
  return captured;
}

const searchJql = (g: SecurityGateway) => () =>
  g.jira().searchJql({
    jql: jql.query(jql.and(jql.eq('labels', JQL_VALUE), jql.contains('summary', JQL_VALUE))),
    fields: [],
    pageSize: 1,
  });
const searchPages = (g: SecurityGateway) => () =>
  g.confluence().searchPages({
    cql: buildCql({ type: 'page', where: cql.and(cql.space('QS'), cql.text(CQL_VALUE)) }),
  });
const findGroups = (g: SecurityGateway) => () => g.jira().findGroups({ query: GROUP_QUERY });
const listProjects = (g: SecurityGateway) => () => g.jira().listProjects({ query: PROJECT_QUERY });
const listVersions = (g: SecurityGateway) => () =>
  g.confluence().listPageVersions(PAGE_ID, { pageSize: 1 });
const everyQueryCall = (g: SecurityGateway) => [
  searchJql(g),
  searchPages(g),
  findGroups(g),
  listProjects(g),
];

const SCENARIOS: readonly (readonly [
  string,
  readonly FetchReply[],
  (g: SecurityGateway) => readonly (() => Promise<unknown>)[],
])[] = [
  [
    'success across pages, with tokens from upstream',
    [
      reply(200, { issues: [issueJson('10001')], nextPageToken: PAGE_TOKEN, isLast: false }),
      reply(200, { issues: [issueJson('10002')], isLast: true }),
      reply(200, {
        results: [v2Version(7)],
        _links: { next: `/wiki/api/v2/pages/${PAGE_ID}/versions?cursor=${CURSOR}` },
      }),
      reply(200, { results: [v2Version(6)], _links: {} }),
    ],
    (g) => [searchJql(g), listVersions(g)],
  ],
  ['400 echoing the request', [echo(400)], everyQueryCall],
  ['401, 403 and 404 echoing the request', [echo(401), echo(403), echo(404)], everyQueryCall],
  ['429 with a long Retry-After', [echo(429, { 'retry-after': '30' })], everyQueryCall],
  [
    '429 then success',
    [echo(429, { 'retry-after': '1' }), reply(200, { groups: [] })],
    (g) => [findGroups(g)],
  ],
  [
    '5xx until the breaker opens',
    [echo(503)],
    (g) => Array.from({ length: 4 }, () => everyQueryCall(g)).flat(),
  ],
  ['500, 502 and 504', [echo(500), echo(502), echo(504)], everyQueryCall],
  [
    'a redirect to elsewhere',
    [echo(302, { location: `https://evil.example/?t=${USER_TOKEN}` })],
    everyQueryCall,
  ],
  ['DNS failure', [networkFailure('ENOTFOUND')], everyQueryCall],
  ['connection reset', [networkFailure('ECONNRESET')], everyQueryCall],
  ['a timeout', [hang], (g) => [searchJql(g)]],
  ['a malformed body', [reply(200, { ...ECHO, issues: 'not a list' })], everyQueryCall],
  [
    'an oversized body',
    [
      () =>
        Promise.resolve({
          status: 200,
          headers: { get: () => null },
          body: textStream(`{"echo":"${USER_TOKEN} ${JQL_VALUE}${' '.repeat(3 * 1024 * 1024)}"}`),
        }),
    ],
    (g) => [searchJql(g)],
  ],
  [
    'policy refusals',
    [echo(200)],
    (g) => [
      () =>
        g
          .jira(g.call('DISPLAY_READ', 'APP', contextFor(PRINCIPALS.APP)))
          .findGroups({ query: GROUP_QUERY }),
      () =>
        g
          .jira(
            g.call(
              'DISPLAY_READ',
              'USER',
              contextFor(PRINCIPALS.USER, { tokens: { user: false, app: true } }),
            ),
          )
          .findGroups({ query: GROUP_QUERY }),
      () =>
        g.confluence(g.call('LINK_METADATA_SYNC')).getPage(PAGE_ID, { body: 'storage' as 'none' }),
    ],
  ],
];

describe('redaction (T15-033, S15-DR-028)', () => {
  it.each(SCENARIOS)(
    '%s: no token or query value in signals, errors or output',
    async (_name, replies, calls) => {
      const captured = await scenario(replies, calls);
      const surfaces = [
        ...captured.signals.map((signal) => `signal ${exposed(signal)}`),
        ...captured.errors.map((error) => `error ${exposed(error)}`),
        ...written.map((line) => `output ${line}`),
      ];
      const leaks = surfaces.flatMap((text) =>
        FORBIDDEN.filter((needle) => text.includes(needle)).map(
          (needle) => `${needle} in ${text.slice(0, 120)}`,
        ),
      );
      expect(leaks).toEqual([]);
      expect(captured.signals.length + captured.errors.length).toBeGreaterThan(0);
    },
  );

  it('the leak check finds a token or query value wherever an error keeps it', () => {
    const leaky = new Error('request failed', {
      cause: Object.assign(new Error('upstream'), { url: `/x?q=${GROUP_QUERY}` }),
    });
    const text = exposed({ signal: 'x', error: leaky, header: `Bearer ${USER_TOKEN}` });
    expect(FORBIDDEN.filter((needle) => text.includes(needle))).toEqual([
      USER_TOKEN,
      GROUP_QUERY,
      'Bearer',
    ]);
  });

  it('exercised every hook, so the checks above are not vacuous', async () => {
    const seen = new Set<keyof GatewayHooks>();
    for (const [, replies, calls] of SCENARIOS) {
      for (const hook of (await scenario(replies, calls)).hooks) seen.add(hook);
    }
    expect([...seen].sort()).toEqual([
      'onBreakerTransition',
      'onPolicyViolation',
      'onRateLimited',
      'onRequest',
    ]);
  });

  it('errors expose only their code, message key and safe detail', async () => {
    const captured = await scenario([echo(400)], everyQueryCall);
    expect(captured.errors.length).toBe(4);
    for (const error of captured.errors) {
      expect(Object.keys(error as object).sort()).toEqual([
        'code',
        'detail',
        'messageKey',
        'name',
        'retryAfterSeconds',
        'retryable',
      ]);
    }
  });
});
