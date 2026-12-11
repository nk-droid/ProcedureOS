import { describe, expect, expectTypeOf, it } from 'vitest';
import { PRINCIPALS } from '../../test/support/context.js';
import { RULE, callAs, issueJson, jiraSetup } from '../../test/support/jira.js';
import { json, respond } from '../../test/support/scripted-transport.js';
import type { GatewayCall } from '../call.js';
import { GatewayError } from '../errors/gateway-error.js';
import { JIRA_METHOD_CLASSES } from './operation.js';

const viewer = callAs(PRINCIPALS.USER, 'DISPLAY_READ', 'USER');

describe('getIssue (S15-AC-002, offline half)', () => {
  it('returns ID, key, project, status category and retrievedAt as the user', async () => {
    const { client, settle, transport } = jiraSetup(
      json(200, issueJson(10001, { key: 'QA-7' }), { 'x-arequestid': 'req-1' }),
    );
    const result = await settle(client(viewer).getIssue({ issueId: '10001' }, []));
    expect(result).toEqual({
      issue: {
        id: '10001',
        key: 'QA-7',
        projectId: '10000',
        projectKey: 'QA',
        statusName: 'In Review',
        statusCategory: 'IN_PROGRESS',
        updatedAt: '2026-12-10T12:30:00.000Z',
        fields: {},
        customFields: {},
      },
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
          query: { fields: 'project,status,updated' },
        },
        as: 'USER',
        atMs: Date.parse('2026-12-10T12:00:00.000Z'),
      },
    ]);
  });

  it('reads by key and types the selected fields', async () => {
    const body = issueJson(10001, {
      fields: {
        summary: 'Torque out of spec',
        issuetype: { id: '10004', name: 'Bug', subtask: false, iconUrl: 'x' },
        assignee: { accountId: '557058:abc', displayName: 'Ana', emailAddress: 'dropped' },
        priority: null,
        created: '2026-12-01T09:00:00.000+0000',
        parent: { id: '9999', key: 'QA-1', fields: { summary: 'dropped' } },
      },
    });
    const { client, settle, transport } = jiraSetup(json(200, body));
    const { issue } = await settle(
      client(viewer).getIssue({ issueKey: 'QA-7' }, [
        'summary',
        'issuetype',
        'assignee',
        'priority',
        'created',
        'parent',
        'resolution',
      ]),
    );
    expectTypeOf(issue.fields.summary).toEqualTypeOf<string>();
    expectTypeOf(issue.fields).not.toHaveProperty('labels');
    expect(issue.fields).toEqual({
      summary: 'Torque out of spec',
      issuetype: { id: '10004', name: 'Bug', subtask: false },
      assignee: { accountId: '557058:abc', displayName: 'Ana' },
      priority: null,
      created: '2026-12-01T09:00:00.000Z',
      parent: { id: '9999', key: 'QA-1' },
      resolution: null,
    });
    expect(transport.calls[0]!.request).toMatchObject({
      path: '/rest/api/3/issue/QA-7',
      query: {
        fields:
          'project,status,updated,summary,issuetype,assignee,priority,created,parent,resolution',
      },
    });
  });

  it('maps status categories and keeps unknown ones as UNKNOWN', async () => {
    const categories: Record<string, string> = {};
    for (const key of ['new', 'indeterminate', 'done', 'undefined', 'constructor']) {
      const body = issueJson(1, {
        fields: { status: { name: 'S', statusCategory: { key } } },
      });
      const { client, settle } = jiraSetup(json(200, body));
      const { issue } = await settle(client(viewer).getIssue({ issueId: '1' }, []));
      categories[key] = issue.statusCategory;
    }
    expect(categories).toEqual({
      new: 'TO_DO',
      indeterminate: 'IN_PROGRESS',
      done: 'DONE',
      undefined: 'UNKNOWN',
      constructor: 'UNKNOWN',
    });
  });

  it('treats a body without the used fields as SOURCE_UNAVAILABLE', async () => {
    const broken = { id: '1', key: 'QA-1', fields: { status: { name: 'Open' } } };
    const { client, failure } = jiraSetup(json(200, broken));
    expect(await failure(client(viewer).getIssue({ issueId: '1' }, []))).toMatchObject({
      code: 'SOURCE_UNAVAILABLE',
      detail: { row: 'BODY_INVALID' },
    });
  });

  it('maps a 404 to NOT_FOUND (deleted and invisible look the same, E-03)', async () => {
    const { client, failure } = jiraSetup(respond(404));
    expect(await failure(client(viewer).getIssue({ issueId: '1' }, []))).toMatchObject({
      code: 'NOT_FOUND',
    });
  });

  it('validates references before any I/O (S15-DR-019)', async () => {
    const { client, failure, transport } = jiraSetup(json(200, issueJson(1)));
    const refs = [
      { issueId: '../1' },
      { issueId: '1/../../admin' },
      { issueId: '' },
      { issueId: '١' },
      { issueKey: 'qa-1' },
      { issueKey: 'QA-1?x=1' },
      { issueKey: 'QA' },
    ];
    for (const ref of refs) {
      expect(await failure(client(viewer).getIssue(ref, []))).toMatchObject({
        code: 'VALIDATION_FAILED',
      });
    }
    expect(transport.calls).toHaveLength(0);
  });

  it('applies the principal policy before I/O (S15-AC-003)', async () => {
    const { client, failure, transport } = jiraSetup(json(200, issueJson(1)));
    const appDisplay = callAs(PRINCIPALS.APP, 'DISPLAY_READ', 'APP');
    expect(await failure(client(appDisplay).getIssue({ issueId: '1' }, []))).toMatchObject({
      code: 'FORBIDDEN',
      detail: { policyReason: 'PRINCIPAL_MODE' },
    });
    expect(transport.calls).toHaveLength(0);
  });

  it('reads link metadata as the app with summary fields only', async () => {
    const sync = callAs(PRINCIPALS.SYSTEM_JOB, 'LINK_METADATA_SYNC', 'APP');
    const { client, settle, failure, transport } = jiraSetup(json(200, issueJson(5)));
    expect(await failure(client(sync).getIssue({ issueId: '5' }, ['summary']))).toMatchObject({
      code: 'FORBIDDEN',
    });
    expect(transport.calls).toHaveLength(0);
    const { issue, meta } = await settle(client(sync).getIssue({ issueId: '5' }, []));
    expect(issue.statusCategory).toBe('IN_PROGRESS');
    expect(meta.accessContext).toBe('APP_SERVICE_PRINCIPAL');
  });
});

describe('method and operation-class binding', () => {
  it('refuses a method under an operation class it does not belong to, before any I/O', async () => {
    const { client, failure, transport } = jiraSetup(json(200, issueJson(1)));
    const identity = callAs(PRINCIPALS.USER, 'IDENTITY_LOOKUP', 'USER');
    const write = callAs(PRINCIPALS.USER, 'WORK_ITEM_WRITE', 'APP', { workItemRule: RULE });
    const probe = callAs(PRINCIPALS.APP, 'HEALTH_PROBE', 'APP');
    const errors = [
      await failure(client(identity).getIssue({ issueId: '1' }, [])),
      await failure(client(probe).visibleIssueIds(['1'])),
    ];
    expect(errors.every((e) => e instanceof GatewayError && e.code === 'FORBIDDEN')).toBe(true);
    expect(transport.calls).toHaveLength(0);

    // A work-item job may read back what it wrote (design §6.4).
    const readback = jiraSetup(json(200, issueJson(1)));
    await expect(
      readback.settle(readback.client(write).getIssue({ issueId: '1' }, [])),
    ).resolves.toMatchObject({ issue: { id: '1' } });
  });

  it('binds every method to at least one operation class', () => {
    const empty = Object.entries(
      JIRA_METHOD_CLASSES as Readonly<Record<string, readonly string[]>>,
    ).filter(([, classes]) => classes.length === 0);
    expect(empty).toEqual([]);
  });

  it('returns a rejected promise, never a synchronous throw', () => {
    const { client } = jiraSetup(json(200, issueJson(1)));
    const call: GatewayCall = callAs(PRINCIPALS.USER, 'HEALTH_PROBE', 'USER');
    let promise: Promise<unknown> | undefined;
    expect(() => {
      promise = client(call).getIssue({ issueId: '1' }, []);
    }).not.toThrow();
    return expect(promise).rejects.toMatchObject({ code: 'FORBIDDEN' });
  });
});
