import { describe, expect, expectTypeOf, it } from 'vitest';
import { PRINCIPALS } from '../testing/context.js';
import { callAs, jiraSetup } from '../../test/support/jira.js';
import { json, respond } from '../../test/support/scripted-transport.js';
import type { Reply } from '../../test/support/scripted-transport.js';
import { GatewayError } from '../errors/gateway-error.js';

const viewer = callAs(PRINCIPALS.USER, 'DISPLAY_READ', 'USER');
const probe = callAs(PRINCIPALS.SYSTEM_JOB, 'HEALTH_PROBE', 'APP');

const failed = (error: unknown) =>
  error instanceof GatewayError ? { code: error.code, detail: error.detail } : error;

const projectJson = (n: number) => ({
  self: `https://example.invalid/rest/api/3/project/${String(n)}`,
  id: String(10_000 + n),
  key: `P${String(n)}`,
  name: `Project ${String(n)}`,
  projectTypeKey: 'software',
  lead: { accountId: 'never-kept' },
});

/** `GET /project/search` over `total` projects, offset-paged. [VERIFY: SPK-03 Q02] */
const projectSearch =
  (total: number): Reply =>
  (request, options) => {
    const startAt = Number(request.query?.['startAt'] ?? '0');
    const maxResults = Number(request.query?.['maxResults'] ?? '50');
    const count = Math.max(0, Math.min(maxResults, total - startAt));
    const values = Array.from({ length: count }, (_, i) => projectJson(startAt + i));
    return json(200, { startAt, maxResults, total, isLast: startAt + count >= total, values })(
      request,
      options,
    );
  };

describe('getProject', () => {
  it('reads a project by ID or key as the user', async () => {
    const { client, settle, transport } = jiraSetup(json(200, projectJson(1)));
    const byId = await settle(client(viewer).getProject('10001'));
    const byKey = await settle(client(viewer).getProject('P1'));
    expect(byId.project).toEqual({
      id: '10001',
      key: 'P1',
      name: 'Project 1',
      projectTypeKey: 'software',
    });
    expect(byKey.project).toEqual(byId.project);
    expect(byId.meta).toMatchObject({ principalUsed: 'USER', accessContext: 'INVOKING_USER' });
    expect(transport.calls.map((c) => c.request.path)).toEqual([
      '/rest/api/3/project/10001',
      '/rest/api/3/project/P1',
    ]);
  });

  it('is NOT_FOUND for a missing project and refuses malformed references', async () => {
    const { client, failure, transport } = jiraSetup(respond(404));
    const errors = [
      await failure(client(viewer).getProject('10001')),
      await failure(client(viewer).getProject('qa')),
      await failure(client(viewer).getProject('../10001')),
    ];
    expect(errors.map((e) => (failed(e) as { code: string }).code)).toEqual([
      'NOT_FOUND',
      'VALIDATION_FAILED',
      'VALIDATION_FAILED',
    ]);
    expect(transport.calls).toHaveLength(1);
  });

  it('refuses a reference that is not a string, even one that reads as an ID', async () => {
    const { client, failure, transport } = jiraSetup(respond(404));
    let reads = 0;
    const shifty = { toString: () => (reads++ === 0 ? '10001' : '../admin') };
    for (const ref of [10001, ['10001'], Object('10001'), shifty]) {
      const error = await failure(client(viewer).getProject(ref as string));
      expect(failed(error)).toEqual({ code: 'VALIDATION_FAILED', detail: {} });
    }
    expect(transport.calls).toEqual([]);
  });
});

describe('listProjects', () => {
  it('pages through every project under the default cap', async () => {
    const { client, settle, transport } = jiraSetup(projectSearch(120));
    const page = await settle(client(viewer).listProjects({ query: 'Line 2' }));
    expect(page).toMatchObject({ resultCount: 120, truncated: false, pagesFetched: 3 });
    expect(page.items.map((p) => p.key).slice(0, 3)).toEqual(['P0', 'P1', 'P2']);
    expect(transport.calls.map((c) => c.request.query)).toEqual([
      { startAt: '0', maxResults: '50', orderBy: 'key', query: 'Line 2' },
      { startAt: '50', maxResults: '50', orderBy: 'key', query: 'Line 2' },
      { startAt: '100', maxResults: '50', orderBy: 'key', query: 'Line 2' },
    ]);
  });

  it('stops at the cap and reports truncation (S15-DR-027)', async () => {
    const { client, settle, transport } = jiraSetup(projectSearch(120));
    const page = await settle(client(viewer).listProjects({ pageSize: 500, maxResults: 60 }));
    expect(page).toMatchObject({ resultCount: 60, truncated: true, pagesFetched: 2 });
    expect(transport.calls.map((c) => c.request.query?.['maxResults'])).toEqual(['50', '10']);
    expect(transport.calls[0]?.request.query).not.toHaveProperty('query');
  });

  it('refuses query text with control characters before any I/O', async () => {
    const { client, failure, transport } = jiraSetup(projectSearch(1));
    const error = await failure(client(viewer).listProjects({ query: 'a\u0000b' }));
    expect(failed(error)).toEqual({ code: 'VALIDATION_FAILED', detail: {} });
    expect(transport.calls).toEqual([]);
  });
});

describe('getFields and getIssueTypesForProject', () => {
  it('returns field definitions with their schema types', async () => {
    const { client, settle } = jiraSetup(
      json(200, [
        { id: 'summary', name: 'Summary', custom: false, schema: { type: 'string' } },
        {
          id: 'customfield_10050',
          key: 'customfield_10050',
          name: 'Run',
          custom: true,
          schema: {
            type: 'string',
            custom: 'com.atlassian.jira.plugin.system.customfieldtypes:url',
          },
        },
        { id: 'issuekey', name: 'Key', custom: false },
      ]),
    );
    const result = await settle(client(viewer).getFields());
    expect(result.fields).toEqual([
      { id: 'summary', name: 'Summary', custom: false, schemaType: 'string' },
      {
        id: 'customfield_10050',
        name: 'Run',
        custom: true,
        schemaType: 'string',
        customType: 'com.atlassian.jira.plugin.system.customfieldtypes:url',
      },
      { id: 'issuekey', name: 'Key', custom: false },
    ]);
  });

  it('returns a project’s issue types', async () => {
    const { client, settle, transport } = jiraSetup(
      json(200, [
        { id: '10004', name: 'Bug', subtask: false, hierarchyLevel: 0 },
        { id: '10005', name: 'Sub-task', subtask: true, hierarchyLevel: -1 },
      ]),
    );
    const result = await settle(client(viewer).getIssueTypesForProject('10000'));
    expect(result.types).toEqual([
      { id: '10004', name: 'Bug', subtask: false, hierarchyLevel: 0 },
      { id: '10005', name: 'Sub-task', subtask: true, hierarchyLevel: -1 },
    ]);
    expect(transport.calls[0]?.request).toMatchObject({
      path: '/rest/api/3/issuetype/project',
      query: { projectId: '10000' },
    });
  });

  it('refuses a project key where an ID is required', async () => {
    const { client, failure, transport } = jiraSetup(json(200, []));
    const error = await failure(client(viewer).getIssueTypesForProject('QA'));
    expect(failed(error)).toEqual({ code: 'VALIDATION_FAILED', detail: {} });
    expect(transport.calls).toEqual([]);
  });
});

describe('getMyPermissions', () => {
  const permissionsJson = (granted: Readonly<Record<string, boolean>>) => ({
    permissions: Object.fromEntries(
      Object.entries(granted).map(([key, have]) => [
        key,
        { id: '1', key, name: key, type: 'PROJECT', havePermission: have },
      ]),
    ),
  });

  it('returns exactly the requested permissions for a project', async () => {
    const { client, settle, transport } = jiraSetup(
      json(200, permissionsJson({ BROWSE_PROJECTS: true, CREATE_ISSUES: false })),
    );
    const result = await settle(
      client(viewer).getMyPermissions({
        projectId: '10000',
        permissions: ['CREATE_ISSUES', 'BROWSE_PROJECTS', 'CREATE_ISSUES'],
      }),
    );
    expect(result.granted).toEqual({ CREATE_ISSUES: false, BROWSE_PROJECTS: true });
    expectTypeOf(result.granted).toEqualTypeOf<
      Readonly<Record<'CREATE_ISSUES' | 'BROWSE_PROJECTS', boolean>>
    >();
    expect(transport.calls[0]?.request).toMatchObject({
      path: '/rest/api/3/mypermissions',
      query: { permissions: 'CREATE_ISSUES,BROWSE_PROJECTS', projectId: '10000' },
    });
  });

  it('reads the app’s own permissions for the health probe', async () => {
    const { client, settle, transport } = jiraSetup(
      json(200, permissionsJson({ BROWSE_PROJECTS: true })),
    );
    const result = await settle(
      client(probe).getMyPermissions({ issueId: '10042', permissions: ['BROWSE_PROJECTS'] }),
    );
    expect(result).toMatchObject({
      granted: { BROWSE_PROJECTS: true },
      meta: { principalUsed: 'APP' },
    });
    expect(transport.calls[0]?.request.query).toEqual({
      permissions: 'BROWSE_PROJECTS',
      issueId: '10042',
    });
  });

  it('fails a response that leaves a requested permission out', async () => {
    const { client, failure } = jiraSetup(json(200, permissionsJson({ BROWSE_PROJECTS: true })));
    const error = await failure(
      client(viewer).getMyPermissions({ permissions: ['BROWSE_PROJECTS', 'CREATE_ISSUES'] }),
    );
    expect(failed(error)).toMatchObject({
      code: 'SOURCE_UNAVAILABLE',
      detail: { row: 'BODY_INVALID' },
    });
  });

  it('refuses empty, unknown or malformed requests before any I/O', async () => {
    const { client, failure, transport } = jiraSetup(json(200, permissionsJson({})));
    const errors = [
      await failure(client(viewer).getMyPermissions({ permissions: [] })),
      await failure(
        client(viewer).getMyPermissions({
          permissions: ['ADMINISTER' as 'BROWSE_PROJECTS'],
        }),
      ),
      await failure(
        client(viewer).getMyPermissions({ projectId: 'QA', permissions: ['BROWSE_PROJECTS'] }),
      ),
    ];
    expect(errors.map(failed)).toEqual(
      errors.map(() => ({ code: 'VALIDATION_FAILED', detail: {} })),
    );
    expect(transport.calls).toEqual([]);
  });
});

describe('serverInfo', () => {
  it('is healthy on any well-formed JSON object, as the app', async () => {
    const { client, settle, transport } = jiraSetup(
      json(200, { baseUrl: 'https://example.invalid', deploymentType: 'Cloud' }),
    );
    const result = await settle(client(probe).serverInfo());
    expect(result).toMatchObject({ ok: true, meta: { principalUsed: 'APP' } });
    expect(transport.calls[0]?.request.path).toBe('/rest/api/3/serverInfo');
  });

  it('fails on a body that is not an object', async () => {
    const { client, failure } = jiraSetup(json(200, ['not', 'an', 'object']));
    const error = await failure(client(probe).serverInfo());
    expect(failed(error)).toMatchObject({ detail: { row: 'BODY_INVALID' } });
  });

  it('runs only as a health probe, and never as the user', async () => {
    const { client, failure, transport } = jiraSetup(json(200, {}));
    const errors = [
      await failure(client(viewer).serverInfo()),
      await failure(client(callAs(PRINCIPALS.USER, 'HEALTH_PROBE', 'USER')).serverInfo()),
    ];
    expect(errors.map((e) => (failed(e) as { code: string }).code)).toEqual([
      'FORBIDDEN',
      'FORBIDDEN',
    ]);
    expect(transport.calls).toEqual([]);
  });
});

describe('getProjectIssueSecurity', () => {
  it('is NONE when Jira answers 404 for the project scheme, read as the user', async () => {
    const { client, settle, transport } = jiraSetup(
      json(404, { errorMessages: ['Security level for project 10234 does not exist.'] }),
    );
    const result = await settle(client(viewer).getProjectIssueSecurity('10234'));
    expect(result).toMatchObject({ scheme: 'NONE' });
    expect(transport.calls[0]?.request).toMatchObject({
      method: 'GET',
      path: '/rest/api/3/project/10234/issuesecuritylevelscheme',
    });
  });

  it('is PRESENT when the project has a scheme', async () => {
    const { client, settle } = jiraSetup(
      json(200, { id: '10000', name: 'Restricted', defaultSecurityLevelId: '10001', levels: [] }),
    );
    const result = await settle(client(viewer).getProjectIssueSecurity('10234'));
    expect(result).toMatchObject({ scheme: 'PRESENT', meta: { principalUsed: 'USER' } });
  });

  it('surfaces the refusal a non-administrator gets instead of reading it as none', async () => {
    const { client, failure } = jiraSetup(respond(403));
    const error = await failure(client(viewer).getProjectIssueSecurity('10234'));
    expect((failed(error) as { code: string }).code).toBe('SOURCE_ACCESS_DENIED');
  });

  it('runs only as the user, and refuses a project key before any I/O', async () => {
    const { client, failure, transport } = jiraSetup(json(200, { values: [] }));
    const errors = [
      await failure(client(probe).getProjectIssueSecurity('10234')),
      await failure(client(viewer).getProjectIssueSecurity('NSQ')),
    ];
    expect(errors.map((e) => (failed(e) as { code: string }).code)).toEqual([
      'FORBIDDEN',
      'VALIDATION_FAILED',
    ]);
    expect(transport.calls).toEqual([]);
  });
});
