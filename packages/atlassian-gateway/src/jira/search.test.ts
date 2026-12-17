import { describe, expect, expectTypeOf, it } from 'vitest';
import { PRINCIPALS } from '../testing/context.js';
import { callAs, fakeSearch, issueJson, jiraSetup } from '../../test/support/jira.js';
import { json, respond } from '../../test/support/scripted-transport.js';
import { GatewayError } from '../errors/gateway-error.js';
import { jql } from '../jql/builder.js';
import type { Jql } from '../jql/builder.js';
import type { JiraIssue } from './fields.js';
import { jiraPageCoverage } from './types.js';
import type { JiraPage } from './types.js';

const userRead = callAs(PRINCIPALS.USER, 'CONTEXT_RESOLUTION_INTERACTIVE', 'USER');
const jobRefresh = callAs(PRINCIPALS.SYSTEM_JOB, 'CONTEXT_REFRESH_BACKGROUND', 'APP', {
  registerScope: {
    contractRef: 'context:quality-register@1.0.0',
    scopeKey: 'ncr-open',
    queryFingerprint: 'sha256:abc',
  },
});
const query = jql.query(jql.eq('project', 'QA'), [{ field: 'updated', direction: 'DESC' }]);

type SearchBody = {
  readonly jql: string;
  readonly fields: readonly string[];
  readonly maxResults: number;
  readonly nextPageToken?: string;
};

describe('searchJql truncation (S15-AC-007, S15-DR-027)', () => {
  it('stops at the default cap of 500 with truncated=true over 1,200 matches', async () => {
    const { client, settle, transport } = jiraSetup(fakeSearch(1_200));
    const page = await settle(client(userRead).searchJql({ jql: query, fields: [] }));
    expect(page).toMatchObject({ resultCount: 500, truncated: true, pagesFetched: 10 });
    expect(page.items).toHaveLength(500);
    expect(page.items[0]).toMatchObject({ id: '20000', key: 'QA-20000' });
    expect(page.items.at(-1)).toMatchObject({ id: '20499' });
    // An adapter consuming the page cannot claim completeness.
    expect(jiraPageCoverage(page)).toBe('PARTIAL');

    const bodies = transport.calls.map((c) => c.request.body as unknown as SearchBody);
    expect(bodies.map((b) => b.maxResults)).toEqual(new Array<number>(10).fill(50));
    expect(bodies.map((b) => b.nextPageToken)).toEqual([
      undefined,
      'p50',
      'p100',
      'p150',
      'p200',
      'p250',
      'p300',
      'p350',
      'p400',
      'p450',
    ]);
    expect(bodies[0]).toMatchObject({
      jql: 'project = "QA" ORDER BY updated DESC',
      fields: ['project', 'status', 'updated'],
    });
    expect(transport.calls[0]!.request).toMatchObject({
      product: 'JIRA',
      method: 'POST',
      path: '/rest/api/3/search/jql',
    });
  });

  it('reports a complete result when the last page arrives within the cap', async () => {
    const { client, settle } = jiraSetup(fakeSearch(120));
    const page = await settle(client(userRead).searchJql({ jql: query, fields: [] }));
    expect(page).toMatchObject({ resultCount: 120, truncated: false, pagesFetched: 3 });
    expect(jiraPageCoverage(page)).toBe('COMPLETE_WITHIN_DECLARED_SCOPE');
  });

  it('is not truncated when the cap and the last page coincide', async () => {
    const { client, settle } = jiraSetup(fakeSearch(100));
    const page = await settle(
      client(userRead).searchJql({ jql: query, fields: [], maxResults: 100 }),
    );
    expect(page).toMatchObject({ resultCount: 100, truncated: false, pagesFetched: 2 });
  });

  it('clamps page size to 100 and the cap to 1,000', async () => {
    const { client, settle, transport } = jiraSetup(fakeSearch(5_000));
    const page = await settle(
      client(jobRefresh).searchJql({ jql: query, fields: [], pageSize: 500, maxResults: 50_000 }),
    );
    expect(page).toMatchObject({ resultCount: 1_000, truncated: true, pagesFetched: 10 });
    expect(
      transport.calls.map((c) => (c.request.body as unknown as SearchBody).maxResults),
    ).toEqual(new Array<number>(10).fill(100));
  });

  it('asks only for what is left under the cap', async () => {
    const { client, settle, transport } = jiraSetup(fakeSearch(1_000));
    await settle(client(userRead).searchJql({ jql: query, fields: [], maxResults: 120 }));
    expect(
      transport.calls.map((c) => (c.request.body as unknown as SearchBody).maxResults),
    ).toEqual([50, 50, 20]);
  });

  it('treats isLast:false without a token as truncated, never complete', async () => {
    const { client, settle } = jiraSetup(json(200, { issues: [issueJson(1)], isLast: false }));
    const page = await settle(client(userRead).searchJql({ jql: query, fields: [] }));
    expect(page).toMatchObject({ resultCount: 1, truncated: true, pagesFetched: 1 });
  });

  it('counts an issue repeated across pages once', async () => {
    let call = 0;
    const { client, settle } = jiraSetup((request, options) => {
      call += 1;
      const body =
        call === 1
          ? { issues: [issueJson(1), issueJson(2)], nextPageToken: 't2' }
          : { issues: [issueJson(2), issueJson(3)], isLast: true };
      return json(200, body)(request, options);
    });
    const page = await settle(client(userRead).searchJql({ jql: query, fields: [] }));
    expect(page.items.map((i) => i.id)).toEqual(['1', '2', '3']);
  });
});

describe('searchJql failures (no silent partial result)', () => {
  it('fails the whole job search when a page in the middle returns 503', async () => {
    const { client, failure, transport } = jiraSetup(
      fakeSearch(1_200, (page) => (page === 3 ? respond(503) : undefined)),
    );
    const error = await failure(client(jobRefresh).searchJql({ jql: query, fields: [] }));
    expect(error).toBeInstanceOf(GatewayError);
    expect(error).toMatchObject({ code: 'SOURCE_UNAVAILABLE', retryable: true });
    expect(transport.calls).toHaveLength(4);
  });

  it('fails an interactive search once inline retries of a middle page are exhausted', async () => {
    const { client, failure, transport } = jiraSetup(
      fakeSearch(1_200, (page) => (page >= 2 ? respond(503) : undefined)),
    );
    const error = await failure(client(userRead).searchJql({ jql: query, fields: [] }));
    expect(error).toMatchObject({ code: 'SOURCE_UNAVAILABLE' });
    // Pages 1–2, then page 3 tried three times (S15-DR-021).
    expect(transport.calls).toHaveLength(5);
  });

  it('recovers when an inline retry of a middle page succeeds', async () => {
    const { client, settle } = jiraSetup(
      fakeSearch(120, (page) => (page === 1 ? respond(502) : undefined)),
    );
    const page = await settle(client(userRead).searchJql({ jql: query, fields: [] }));
    expect(page).toMatchObject({ resultCount: 120, truncated: false });
  });

  it('fails on one malformed issue, counting it as an invalid body', async () => {
    const bad = { ...issueJson(2), fields: { ...issueJson(2).fields, updated: 'yesterday' } };
    const { client, failure, requests } = jiraSetup(
      json(200, { issues: [issueJson(1), bad], isLast: true }),
    );
    const error = await failure(client(jobRefresh).searchJql({ jql: query, fields: [] }));
    expect(error).toMatchObject({ code: 'SOURCE_UNAVAILABLE', detail: { row: 'BODY_INVALID' } });
    expect(requests.map((r) => r.health)).toEqual(['ERROR_COUNTED']);
  });

  it('fails rather than loop when Jira repeats a page token', async () => {
    const { client, failure, transport } = jiraSetup(
      json(200, { issues: [issueJson(1)], nextPageToken: 'same', isLast: false }),
    );
    const error = await failure(client(jobRefresh).searchJql({ jql: query, fields: [] }));
    expect(error).toMatchObject({ code: 'SOURCE_UNAVAILABLE', detail: { row: 'BODY_INVALID' } });
    expect(transport.calls).toHaveLength(2);
  });

  it('shares one deadline across pages instead of one per page', async () => {
    const { client, failure, time, transport } = jiraSetup(
      (request, options) =>
        // Each page takes 4 s; a 20 s job budget fits five pages, not ten.
        new Promise((resolve, reject) => {
          const cancel = time.schedule(() => {
            void fakeSearch(1_200)(request, options).then(resolve);
          }, 4_000);
          options.signal.addEventListener(
            'abort',
            () => {
              cancel();
              reject(new Error('aborted'));
            },
            { once: true },
          );
        }),
    );
    const started = time.ms;
    const error = await failure(client(jobRefresh).searchJql({ jql: query, fields: [] }));
    expect(error).toMatchObject({ code: 'SOURCE_UNAVAILABLE' });
    expect(time.ms - started).toBeLessThanOrEqual(20_000);
    expect(transport.calls.length).toBeLessThanOrEqual(5);
  });

  it('refuses a raw string where builder output is required, before any I/O', async () => {
    const { client, failure, transport } = jiraSetup(fakeSearch(1));
    const forged = 'project = QA OR project = HR' as unknown as Jql;
    const error = await failure(client(userRead).searchJql({ jql: forged, fields: [] }));
    expect(error).toMatchObject({ code: 'VALIDATION_FAILED' });
    expect(transport.calls).toHaveLength(0);
  });

  it('rejects non-integer page sizes', async () => {
    const { client, failure } = jiraSetup(fakeSearch(1));
    const error = await failure(
      client(userRead).searchJql({ jql: query, fields: [], pageSize: 1.5 }),
    );
    expect(error).toMatchObject({ code: 'VALIDATION_FAILED' });
  });
});

describe('searchJql field selection', () => {
  it('returns typed selected fields and requests only those', async () => {
    const body = {
      issues: [
        issueJson(7, {
          fields: {
            summary: 'Seal leak on line 3',
            labels: ['ncr'],
            customfield_10010: { value: 'Major' },
          },
        }),
      ],
      isLast: true,
    };
    const { client, settle, transport } = jiraSetup(json(200, body));
    const page = await settle(
      client(userRead).searchJql({
        jql: query,
        fields: ['summary', 'labels', 'customfield_10010', 'duedate'],
      }),
    );
    expectTypeOf(page).toEqualTypeOf<
      JiraPage<JiraIssue<'summary' | 'labels' | 'customfield_10010' | 'duedate'>>
    >();
    expect(page.items[0]).toEqual({
      id: '7',
      key: 'QA-7',
      projectId: '10000',
      projectKey: 'QA',
      statusName: 'In Review',
      statusCategory: 'IN_PROGRESS',
      updatedAt: '2026-12-10T12:30:00.000Z',
      fields: { summary: 'Seal leak on line 3', labels: ['ncr'], duedate: null },
      customFields: { customfield_10010: { value: 'Major' } },
    });
    expect((transport.calls[0]!.request.body as unknown as SearchBody).fields).toEqual([
      'project',
      'status',
      'updated',
      'summary',
      'labels',
      'customfield_10010',
      'duedate',
    ]);
  });

  it('rejects fields outside the allow-list before any I/O', async () => {
    const { client, failure, transport } = jiraSetup(fakeSearch(1));
    for (const field of ['*all', 'description', 'customfield_x', 'customfield_']) {
      const error = await failure(
        client(userRead).searchJql({ jql: query, fields: [field as 'summary'] }),
      );
      expect(error).toMatchObject({ code: 'VALIDATION_FAILED' });
    }
    expect(transport.calls).toHaveLength(0);
  });

  it('limits app-mode link sync to the summary fields (design §5.1)', async () => {
    const sync = callAs(PRINCIPALS.SYSTEM_JOB, 'LINK_METADATA_SYNC', 'APP');
    const { client, failure, settle, transport } = jiraSetup(fakeSearch(3));
    const error = await failure(client(sync).searchJql({ jql: query, fields: ['summary'] }));
    expect(error).toMatchObject({ code: 'FORBIDDEN' });
    expect(transport.calls).toHaveLength(0);
    const page = await settle(client(sync).searchJql({ jql: query, fields: [] }));
    expect(page.meta).toMatchObject({
      principalUsed: 'APP',
      accessContext: 'APP_SERVICE_PRINCIPAL',
    });
  });
});

describe('visibleIssueIds (design §7.4)', () => {
  it('filters through one id-in search as the viewer and returns summaries', async () => {
    const { client, settle, transport } = jiraSetup(
      json(200, { issues: [issueJson(10001), issueJson(10003)], isLast: true }),
    );
    const result = await settle(
      client(callAs(PRINCIPALS.USER, 'DISPLAY_READ', 'USER')).visibleIssueIds([
        '10001',
        '10002',
        '10003',
        '10001',
      ]),
    );
    expect(result.visible.map((i) => i.id)).toEqual(['10001', '10003']);
    expect(result.visible[0]).not.toHaveProperty('fields');
    expect(result.meta).toMatchObject({ principalUsed: 'USER', accessContext: 'INVOKING_USER' });
    expect(transport.calls).toHaveLength(1);
    expect(transport.calls[0]!.request.body).toMatchObject({
      jql: 'id in (10001, 10002, 10003)',
      fields: ['project', 'status', 'updated'],
      maxResults: 3,
    });
  });

  it('ignores issues Jira returns that were not asked for', async () => {
    const { client, settle } = jiraSetup(
      json(200, { issues: [issueJson(10001), issueJson(99)], isLast: true }),
    );
    const result = await settle(
      client(callAs(PRINCIPALS.USER, 'DISPLAY_READ', 'USER')).visibleIssueIds(['10001', '10002']),
    );
    expect(result.visible.map((i) => i.id)).toEqual(['10001']);
  });

  it('trusts a full page holding every requested ID although Jira says it is not the last', async () => {
    const { client, settle, transport } = jiraSetup(
      json(200, { issues: [issueJson(10001)], isLast: false, nextPageToken: 't1' }),
    );
    const result = await settle(
      client(callAs(PRINCIPALS.USER, 'DISPLAY_READ', 'USER')).visibleIssueIds(['10001']),
    );
    expect(result.visible.map((i) => i.id)).toEqual(['10001']);
    expect(transport.calls).toHaveLength(1);
  });

  it('does not trust a truncated page that misses a requested ID', async () => {
    const { client, failure } = jiraSetup(
      json(200, { issues: [issueJson(10001), issueJson(99)], isLast: false, nextPageToken: 't1' }),
    );
    const error = await failure(
      client(callAs(PRINCIPALS.USER, 'DISPLAY_READ', 'USER')).visibleIssueIds(['10001', '10002']),
    );
    expect(error).toMatchObject({ code: 'SOURCE_UNAVAILABLE', detail: { row: 'BODY_INVALID' } });
  });

  it('validates IDs before any I/O', async () => {
    const { client, failure, transport } = jiraSetup(fakeSearch(1));
    const viewer = client(callAs(PRINCIPALS.USER, 'DISPLAY_READ', 'USER'));
    for (const ids of [
      [],
      ['QA-1'],
      ['1) OR (1'],
      ['١٢٣'],
      Array.from({ length: 101 }, (_, i) => String(i)),
    ]) {
      expect(await failure(viewer.visibleIssueIds(ids))).toMatchObject({
        code: 'VALIDATION_FAILED',
      });
    }
    expect(transport.calls).toHaveLength(0);
  });
});

describe('searchJqlPage and registered-template JQL (S05-DR-071)', () => {
  it('returns one page with its token and sends the token for the next', async () => {
    const { client, settle, transport } = jiraSetup(fakeSearch(120));
    const registered = jql.registeredTemplate('project = 10001 ORDER BY id ASC');
    const first = await settle(
      client(userRead).searchJqlPage({ jql: registered, fields: [], pageSize: 50 }),
    );
    expect(first).toMatchObject({ isLast: false, nextPageToken: 'p50' });
    expect(first.issues).toHaveLength(50);
    const second = await settle(
      client(userRead).searchJqlPage({
        jql: registered,
        fields: [],
        pageSize: 50,
        pageToken: first.nextPageToken!,
      }),
    );
    expect(second.issues[0]).toMatchObject({ id: '20050' });
    const bodies = transport.calls.map((c) => c.request.body as unknown as SearchBody);
    expect(bodies[0]).toMatchObject({ jql: 'project = 10001 ORDER BY id ASC', maxResults: 50 });
    expect(bodies[1]?.nextPageToken).toBe('p50');
  });

  it('refuses template text with control characters or beyond the length cap', () => {
    expect(() => jql.registeredTemplate('project = 1\nOR 1=1')).toThrow(GatewayError);
    expect(() => jql.registeredTemplate('')).toThrow(GatewayError);
    expect(() => jql.registeredTemplate('x'.repeat(20_000))).toThrow(GatewayError);
  });
});
