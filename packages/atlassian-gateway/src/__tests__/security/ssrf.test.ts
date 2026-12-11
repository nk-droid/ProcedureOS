import { describe, expect, it } from 'vitest';
import type { FetchReply } from '../../../test/support/fake-fetch.js';
import { CLOUD_ID, codeOf, reply, securityGateway } from '../../../test/support/security.js';
import type { SecurityGateway } from '../../../test/support/security.js';
import { buildCql, cql } from '../../cql/builder.js';
import type { JiraIssueRef } from '../../jira/issues.js';
import { jql } from '../../jql/builder.js';
import { PAGE_ID, v1Hit, v2Version } from '../../testing/fixtures/confluence.js';
import { issueJson, userJson } from '../../testing/fixtures/jira.js';
import { response } from '../../testing/responses.js';

/**
 * T15-033, S15-DR-018/019, NFR-SEC-006: nothing a caller or an upstream response supplies can
 * point a request at another host, port, user or path. Hostile values are `VALIDATION_FAILED`
 * before any request, or travel only as an encoded value on the fixed `api.atlassian.com` URL.
 * Unit coverage of the URL builder and the host allow-list is in `transport/forge-remote.test.ts`.
 */

const JIRA = `/ex/jira/${CLOUD_ID}`;
const CONFLUENCE = `/ex/confluence/${CLOUD_ID}`;

/** Values that try to override the base URL, port, credentials or path. */
const SSRF_VALUES = [
  'https://evil.example/x',
  'http://evil.example',
  '//evil.example/x',
  '/\\evil.example',
  '\\\\evil.example\\x',
  'evil.example',
  'evil.example:443',
  'api.atlassian.com:8443',
  '10001:8443',
  'user:pass@evil.example',
  '10001@evil.example',
  '@evil.example',
  '..',
  '../..',
  `../../../ex/jira/other-cloud/rest/api/3/issue/1`,
  '10001/../../admin',
  '10001/',
  '%2e%2e',
  '%2e%2e%2f',
  '..%2F..%2Fadmin',
  '%2F%2Fevil.example',
  '10001%2F..',
  '10001%252F..',
  '10001%00',
  '10001\u0000',
  '10001\r\nHost: evil.example',
  '10001?redirect=https://evil.example',
  '10001#@evil.example',
  'javascript:alert(1)',
  'file:///etc/passwd',
  '[::1]',
  '127.0.0.1',
  '169.254.169.254',
  'ｅｖｉｌ.example',
  '１０００１／．．',
];

/** Every method that puts a caller value into the URL path, with the path it must use. */
const PATH_METHODS: readonly (readonly [
  string,
  (g: SecurityGateway, value: string) => Promise<unknown>,
])[] = [
  ['jira.getIssue by ID', (g, v) => g.jira().getIssue({ issueId: v }, [])],
  ['jira.getIssue by key', (g, v) => g.jira().getIssue({ issueKey: v }, [])],
  ['jira.getProject', (g, v) => g.jira().getProject(v)],
  [
    'jira.upsertRemoteLink',
    (g, v) =>
      g.jira(g.call('WORK_ITEM_WRITE')).upsertRemoteLink(v, {
        globalId: 'procedureos:run=1',
        url: 'https://procedureos.example/runs/1',
        title: 'Run 1',
      }),
  ],
  [
    'jira.setIssueProperty',
    (g, v) => g.jira(g.call('WORK_ITEM_WRITE')).setIssueProperty(v, 'procedureos', {}),
  ],
  [
    'jira.getIssueProperty',
    (g, v) => g.jira(g.call('WORK_ITEM_WRITE')).getIssueProperty(v, 'procedureos'),
  ],
  ['confluence.getPage', (g, v) => g.confluence().getPage(v, { body: 'none' })],
  [
    'confluence.getPageVersionMetadata',
    (g, v) => g.confluence(g.call('SOURCE_VERSION_METADATA')).getPageVersionMetadata(v),
  ],
  ['confluence.listPageVersions', (g, v) => g.confluence().listPageVersions(v)],
  ['confluence.getSpace', (g, v) => g.confluence().getSpace(v)],
];

/** Every request went to the fixed host, with no credentials, port or path outside the site. */
function onFixedHost(g: SecurityGateway): string[] {
  return g
    .urls()
    .flatMap((url) =>
      url.origin === 'https://api.atlassian.com' &&
      url.username === '' &&
      url.password === '' &&
      url.port === '' &&
      (url.pathname.startsWith(`${JIRA}/rest/`) || url.pathname.startsWith(`${CONFLUENCE}/wiki/`))
        ? []
        : [url.href],
    );
}

describe('SSRF: caller values (T15-033)', () => {
  it.each(PATH_METHODS)(
    '%s refuses URL, host, port, userinfo and traversal values before any request',
    async (_name, call) => {
      const leaked: string[] = [];
      for (const value of SSRF_VALUES) {
        const g = securityGateway();
        const code = await codeOf(g, () => call(g, value));
        if (code !== 'VALIDATION_FAILED' || g.fake.calls.length > 0) {
          leaked.push(
            `${JSON.stringify(value)} -> ${code}, ${String(g.fake.calls.length)} request(s)`,
          );
        }
      }
      expect(leaked).toEqual([]);
    },
  );

  it('ignores extra properties that name a host, URL or site', async () => {
    const extras = {
      baseUrl: 'https://evil.example',
      url: 'https://evil.example/x',
      host: 'evil.example',
      path: '/admin',
      cloudId: 'other-cloud',
      product: 'CONFLUENCE',
    };
    const g = securityGateway({ replies: [reply(200, issueJson('10001'))] });
    const ref = { issueId: '10001', ...extras } as JiraIssueRef;
    await g.run(() => g.jira().getIssue(ref, []));
    const page = { body: 'none', version: 3, ...extras } as const;
    await codeOf(g, () => g.confluence().getPage(PAGE_ID, page));
    const list = { pageSize: 5, ...extras };
    await codeOf(g, () => g.confluence().listPageVersions(PAGE_ID, list));
    expect(g.urls().map((url) => url.pathname)).toEqual([
      `${JIRA}/rest/api/3/issue/10001`,
      `${CONFLUENCE}/wiki/api/v2/pages/${PAGE_ID}`,
      `${CONFLUENCE}/wiki/api/v2/pages/${PAGE_ID}/versions`,
    ]);
    expect(onFixedHost(g)).toEqual([]);
  });

  it('sends free-text query values as one encoded parameter', async () => {
    const hostile = 'x&groupId=1&maxResults=1000#https://evil.example/?a=b';
    const g = securityGateway({ replies: [reply(200, { groups: [] }), reply(200, [])] });
    await codeOf(g, () => g.jira().findGroups({ query: hostile }));
    await codeOf(g, () => g.jira().listProjects({ query: hostile }));
    const [groups, projects] = g.urls();
    expect(groups?.searchParams.getAll('query')).toEqual([hostile]);
    expect([...(groups?.searchParams.keys() ?? [])].sort()).toEqual(['maxResults', 'query']);
    expect(groups?.searchParams.get('maxResults')).not.toBe('1000');
    expect(projects?.searchParams.getAll('query')).toEqual([hostile]);
    expect(projects?.searchParams.getAll('groupId')).toEqual([]);
    expect(onFixedHost(g)).toEqual([]);
  });

  it('sends queries only as body or query values on the fixed search paths', async () => {
    const text = 'https://evil.example/x?a=b';
    const g = securityGateway({
      replies: [reply(200, { issues: [], isLast: true }), reply(200, { results: [] })],
    });
    await g.run(() =>
      g.jira().searchJql({ jql: jql.query(jql.contains('summary', text)), fields: [] }),
    );
    await g.run(() =>
      g.confluence().searchPages({ cql: buildCql({ type: 'page', where: cql.text(text) }) }),
    );
    const [jira, confluence] = g.urls();
    expect(jira?.pathname).toBe(`${JIRA}/rest/api/3/search/jql`);
    expect(jira?.search).toBe('');
    expect(confluence?.pathname).toBe(`${CONFLUENCE}/wiki/rest/api/content/search`);
    expect(confluence?.searchParams.get('cql')).toContain('evil.example');
    expect(onFixedHost(g)).toEqual([]);
  });
});

const redirect =
  (status: number, location: string, body: unknown): FetchReply =>
  () =>
    Promise.resolve(
      response(status, JSON.stringify(body), {
        location,
        'content-type': 'application/json',
      }),
    );

describe('SSRF: upstream responses (T15-033)', () => {
  it.each([301, 302, 303, 307, 308])(
    'a %i redirect is never followed, even with a usable body',
    async (status) => {
      const g = securityGateway({
        replies: [redirect(status, 'https://evil.example/steal', issueJson('10001'))],
      });
      const code = await codeOf(g, () => g.jira().getIssue({ issueId: '10001' }, []));
      expect(code).not.toBe('OK');
      expect(g.fake.calls.length).toBeGreaterThan(0);
      for (const { url, init } of g.fake.calls) {
        const { origin, pathname } = new URL(url);
        expect(`${origin}${pathname}`).toBe(
          `https://api.atlassian.com${JIRA}/rest/api/3/issue/10001`,
        );
        expect(init.redirect).toBe('manual');
      }
    },
  );

  it.each([
    'https://evil.example/wiki/api/v2/pages/163842/versions?cursor=c2&limit=250',
    '//evil.example/x?cursor=c2',
    '/wiki/api/v2/pages/999/versions?cursor=c2&limit=250&body-format=storage',
    'https://user:pw@api.atlassian.com:8443/ex/confluence/other/x?cursor=c2',
  ])('a hostile Confluence next link %s yields only its cursor', async (next) => {
    const g = securityGateway({
      replies: [
        reply(200, { results: [v2Version(7)], _links: { next } }),
        reply(200, { results: [v2Version(6)], _links: {} }),
      ],
    });
    await g.run(() => g.confluence().listPageVersions(PAGE_ID, { pageSize: 1 }));
    const [, second] = g.urls();
    expect(second?.pathname).toBe(`${CONFLUENCE}/wiki/api/v2/pages/${PAGE_ID}/versions`);
    expect(second?.searchParams.get('cursor')).toBe('c2');
    expect(second?.searchParams.get('limit')).toBe('1');
    expect(second?.searchParams.has('body-format')).toBe(false);
    expect(onFixedHost(g)).toEqual([]);
  });

  it('a cursor carrying URL syntax stays one encoded value', async () => {
    const cursor = 'c2&limit=1000#https://evil.example/';
    const next = `/wiki/rest/api/content/search?cursor=${encodeURIComponent(cursor)}`;
    const g = securityGateway({
      replies: [
        reply(200, { results: [v1Hit('101')], _links: { next } }),
        reply(200, { results: [v1Hit('102')], _links: {} }),
      ],
    });
    const query = buildCql({ type: 'page', where: cql.space('QS') });
    await g.run(() => g.confluence().searchPages({ cql: query, pageSize: 1 }));
    const [, second] = g.urls();
    expect(second?.pathname).toBe(`${CONFLUENCE}/wiki/rest/api/content/search`);
    expect(second?.searchParams.getAll('cursor')).toEqual([cursor]);
    expect(second?.searchParams.getAll('limit')).toEqual(['1']);
    expect(onFixedHost(g)).toEqual([]);
  });

  it('a hostile Jira nextPageToken travels only as a body value', async () => {
    const token = 'https://evil.example/?a=b&c=d#x';
    const g = securityGateway({
      replies: [
        reply(200, { issues: [issueJson('10001')], nextPageToken: token, isLast: false }),
        reply(200, { issues: [issueJson('10002')], isLast: true }),
      ],
    });
    const query = jql.query(jql.eq('project', jql.number('10000')));
    await g.run(() => g.jira().searchJql({ jql: query, fields: [], pageSize: 1 }));
    expect(g.urls().map((url) => url.href)).toEqual([
      `https://api.atlassian.com${JIRA}/rest/api/3/search/jql`,
      `https://api.atlassian.com${JIRA}/rest/api/3/search/jql`,
    ]);
    const body = JSON.parse(g.fake.calls[1]?.init.body ?? '{}') as { nextPageToken?: unknown };
    expect(body.nextPageToken).toBe(token);
  });

  it('a Jira offset page naming its own next page is not followed', async () => {
    const nextPage = 'https://evil.example/rest/api/3/group/member?groupId=other&startAt=0';
    const g = securityGateway({
      replies: [
        reply(200, { values: [userJson('acc-1')], isLast: false, nextPage, self: nextPage }),
        reply(200, { values: [userJson('acc-2')], isLast: true }),
      ],
    });
    await g.run(() => g.jira().groupMembers('group-1', { pageSize: 1 }));
    const [, second] = g.urls();
    expect(second?.pathname).toBe(`${JIRA}/rest/api/3/group/member`);
    expect(second?.searchParams.get('groupId')).toBe('group-1');
    expect(onFixedHost(g)).toEqual([]);
  });
});
