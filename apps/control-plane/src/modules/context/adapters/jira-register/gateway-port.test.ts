import { GatewayError } from '@procedureos/atlassian-gateway';
import type { GatewayCall } from '@procedureos/atlassian-gateway';
import type { Instant, TrustedContext } from '@procedureos/contracts';
import { describe, expect, it } from 'vitest';
import { JiraRegisterError } from '../../ports/jira-register.port.js';
import type { JiraPrincipal } from '../../ports/jira-register.port.js';
import { gatewayJiraRegisterPort } from './gateway-port.js';

const DEADLINE = '2026-12-16T10:00:10.000Z' as Instant;
const ctx = {
  principal: { type: 'USER', accountId: 'acc-1' },
  tenantId: 'tnt_01JF0000000000000000000000',
} as unknown as TrustedContext;
const USER: JiraPrincipal = { kind: 'USER', accountId: 'acc-1', accessContext: 'INVOKING_USER' };
const APP: JiraPrincipal = { kind: 'APP', accessContext: 'APP_SERVICE_PRINCIPAL' };
const SCOPE = { contractRef: 'context:q@1.0.0', scopeKey: 'ncr', queryFingerprint: 'sha256:a' };

const raw = (id: string, links: { issueId: string; type: string }[] = []) => ({
  id,
  key: `NCR-${id}`,
  projectId: '10001',
  projectKey: 'NCR',
  updatedAt: '2026-12-16T09:00:00.000Z',
  fields: { issuelinks: links },
  customFields: { customfield_10101: ['SUP-ACME-SITE-01'] },
});

function harness(client: Record<string, unknown>, scope = true) {
  const calls: GatewayCall[] = [];
  const port = gatewayJiraRegisterPort({
    jira: (call) => {
      calls.push(call);
      return client as never;
    },
    context: () => ctx,
    ...(scope ? { registerScope: () => SCOPE } : {}),
  });
  return { port, calls };
}

describe('gatewayJiraRegisterPort (IF-10)', () => {
  it('maps issues: numeric id, updated as version, links, only custom fields selected', async () => {
    const seen: unknown[] = [];
    const { port } = harness({
      searchJqlPage: (q: unknown) => {
        seen.push(q);
        return Promise.resolve({
          issues: [raw('10204', [{ issueId: '10300', type: 'Relates' }])],
          isLast: true,
        });
      },
    });
    const page = await port.search(
      USER,
      { jql: 'project = 10001', fields: ['customfield_10101', 'status'], pageSize: 50 },
      DEADLINE,
    );
    expect(page).toEqual({
      issues: [
        {
          id: '10204',
          key: 'NCR-10204',
          projectId: '10001',
          version: '2026-12-16T09:00:00.000Z',
          fields: { customfield_10101: ['SUP-ACME-SITE-01'] },
          links: [{ issueId: '10300', type: 'Relates' }],
        },
      ],
      isLast: true,
    });
    expect(seen[0]).toMatchObject({ fields: ['customfield_10101', 'issuelinks'], pageSize: 50 });
  });

  it('pages with nextPageToken and passes the token back', async () => {
    const tokens: (string | undefined)[] = [];
    const { port } = harness({
      searchJqlPage: (q: { pageToken?: string }) => {
        tokens.push(q.pageToken);
        return Promise.resolve(
          q.pageToken === undefined
            ? { issues: [raw('1')], isLast: false, nextPageToken: 'tok-2' }
            : { issues: [raw('2')], isLast: true },
        );
      },
    });
    const req = { jql: 'project = 10001', fields: [], pageSize: 1 };
    const first = await port.search(USER, req, DEADLINE);
    expect(first).toMatchObject({ isLast: false, nextPageToken: 'tok-2' });
    const second = await port.search(USER, { ...req, pageToken: 'tok-2' }, DEADLINE);
    expect(second.isLast).toBe(true);
    expect(tokens).toEqual([undefined, 'tok-2']);
  });

  it('calls as the invoking user for USER and under the register scope for APP', async () => {
    const client = { searchJqlPage: () => Promise.resolve({ issues: [], isLast: true }) };
    const { port, calls } = harness(client);
    const req = { jql: 'project = 10001', fields: [], pageSize: 5 };
    await port.search(USER, req, DEADLINE);
    await port.search(APP, req, DEADLINE);
    expect(calls[0]).toMatchObject({
      as: 'USER',
      operationClass: 'CONTEXT_RESOLUTION_INTERACTIVE',
      deadlineAt: DEADLINE,
    });
    expect(calls[1]).toMatchObject({
      as: 'APP',
      operationClass: 'CONTEXT_REFRESH_BACKGROUND',
      registerScope: SCOPE,
    });
    expect(calls[1]?.ctx.principal).toMatchObject({ type: 'APP' });
  });

  it('fails closed: a user other than the request user, an APP call without a scope, no context', async () => {
    const client = { searchJqlPage: () => Promise.resolve({ issues: [], isLast: true }) };
    const req = { jql: 'project = 10001', fields: [], pageSize: 5 };
    const other: JiraPrincipal = { ...USER, accountId: 'acc-2' };
    await expect(harness(client).port.search(other, req, DEADLINE)).rejects.toMatchObject({
      code: 'SOURCE_ACCESS_DENIED',
    });
    await expect(harness(client, false).port.search(APP, req, DEADLINE)).rejects.toMatchObject({
      code: 'SOURCE_ACCESS_DENIED',
    });
    const outside = gatewayJiraRegisterPort({
      jira: () => client as never,
      context: () => undefined,
    });
    await expect(outside.search(USER, req, DEADLINE)).rejects.toBeInstanceOf(JiraRegisterError);
  });

  it.each([
    ['UNAUTHENTICATED', undefined, 'SOURCE_ACCESS_DENIED'],
    ['SOURCE_ACCESS_DENIED', undefined, 'SOURCE_ACCESS_DENIED'],
    ['FORBIDDEN', undefined, 'SOURCE_ACCESS_DENIED'],
    ['NOT_FOUND', undefined, 'SOURCE_UNAVAILABLE'],
    ['RATE_LIMITED', 7, 'RATE_LIMITED'],
    ['SOURCE_UNAVAILABLE', undefined, 'SOURCE_UNAVAILABLE'],
  ] as const)('maps gateway %s to %s', async (code, retryAfterSeconds, expected) => {
    const { port } = harness({
      searchJqlPage: () =>
        Promise.reject(
          new GatewayError(code, retryAfterSeconds === undefined ? {} : { retryAfterSeconds }),
        ),
    });
    const error = await port
      .search(USER, { jql: 'project = 1', fields: [], pageSize: 5 }, DEADLINE)
      .catch((e: unknown) => e);
    expect(error).toBeInstanceOf(JiraRegisterError);
    expect(error).toMatchObject({ code: expected });
    expect((error as JiraRegisterError).retryAfterMs).toBe(
      retryAfterSeconds === undefined ? undefined : 7000,
    );
  });

  it('reads project permissions per project; a hidden project grants nothing', async () => {
    const { port } = harness({
      getMyPermissions: ({ projectId }: { projectId: string }) =>
        projectId === '10001'
          ? Promise.resolve({ granted: { BROWSE_PROJECTS: true } })
          : projectId === '10002'
            ? Promise.resolve({ granted: { BROWSE_PROJECTS: false } })
            : Promise.reject(new GatewayError('NOT_FOUND')),
    });
    await expect(
      port.myPermissions(USER, ['10001', '10002', '10003', 'KEY'], ['BROWSE_PROJECTS']),
    ).resolves.toEqual({ '10001': true, '10002': false, '10003': false, KEY: false });
  });

  it('reports field metadata and an unknown issue security scheme', async () => {
    const { port } = harness({
      getFields: () => Promise.resolve({ fields: [{ id: 'customfield_10101' }, { id: 'status' }] }),
    });
    await expect(
      port.fieldMetadata(USER, ['customfield_10101', 'customfield_99999']),
    ).resolves.toEqual(['customfield_10101']);
    await expect(port.issueSecuritySchemes(USER, ['10001'])).resolves.toEqual({
      '10001': 'UNKNOWN',
    });
  });

  it('reads issues directly: found, not found (404) and denied (401/403)', async () => {
    const { port } = harness({
      getIssue: ({ issueId }: { issueId: string }) => {
        if (issueId === '1') return Promise.resolve({ issue: raw('1') });
        if (issueId === '2') return Promise.reject(new GatewayError('NOT_FOUND'));
        return Promise.reject(new GatewayError('SOURCE_ACCESS_DENIED'));
      },
    });
    const results = await port.readIssues(USER, ['1', '2', '3']);
    expect(results.map((r) => [r.issueId, r.result])).toEqual([
      ['1', 'FOUND'],
      ['2', 'NOT_FOUND'],
      ['3', 'DENIED'],
    ]);
    expect(results[0]?.issue?.id).toBe('1');
  });

  it('reads the title with the links, for the person a direct read is shown to', async () => {
    const asked: unknown[] = [];
    const { port } = harness({
      getIssue: (_ref: unknown, fields: readonly string[]) => {
        asked.push(fields);
        return Promise.resolve({ issue: { ...raw('1'), fields: { summary: 'Open finding' } } });
      },
    });
    const [read] = await port.readIssues(USER, ['1']);
    expect(asked).toEqual([['issuelinks', 'summary']]);
    expect(read?.issue?.fields['summary']).toBe('Open finding');
  });
});
