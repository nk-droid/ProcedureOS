import type { JsonValue, PrefixedId } from '@procedureos/contracts';
import { describe, expect, it } from 'vitest';
import { PRINCIPALS } from '../../test/support/context.js';
import { RULE, callAs, jiraSetup } from '../../test/support/jira.js';
import {
  connectRefused,
  hang,
  json,
  respond,
  socketReset,
} from '../../test/support/scripted-transport.js';
import { GatewayError } from '../errors/gateway-error.js';
import { jqlText } from '../jql/builder.js';
import type { JiraCustomFieldId } from './fields.js';
import type { JiraCreateIssue } from './issues.js';
import { JIRA_PROPERTY_KEY, intentFallbackLabel, intentLookupJql } from './properties.js';
import type { JiraRemoteLink } from './remote-links.js';

type CustomFields = Record<JiraCustomFieldId, JsonValue>;

const JOB_ID: PrefixedId<'ijb'> = 'ijb_01JF0000000000000000000000';
const INTENT = { jobId: JOB_ID, idempotencyKey: 'ik1:5f2b9c' } as const;

const asJob = callAs(PRINCIPALS.SYSTEM_JOB, 'WORK_ITEM_WRITE', 'APP', { workItemRule: RULE });
const asUser = callAs(PRINCIPALS.USER, 'WORK_ITEM_WRITE', 'USER');
const reflectAsJob = callAs(PRINCIPALS.SYSTEM_JOB, 'STATUS_REFLECTION_WRITE', 'APP', {
  workItemRule: RULE,
});

const createRequest = (extra: Partial<JiraCreateIssue> = {}): JiraCreateIssue => ({
  projectId: '10000',
  issueTypeId: '10004',
  summary: 'CAPA: torque check failed on line 2',
  intent: INTENT,
  ...extra,
});

const created = json(201, { id: '10042', key: 'QA-42', self: 'https://example.invalid/x' });

/** The error a failed call rejected with, as a plain object. */
const failed = (error: unknown) =>
  error instanceof GatewayError ? { code: error.code, detail: error.detail } : error;

describe('createIssue', () => {
  it('posts the fields with the intent property and fallback label as the app', async () => {
    const { client, settle, transport } = jiraSetup(created);
    const result = await settle(
      client(asJob).createIssue(
        createRequest({
          description: { type: 'doc', version: 1, content: [] },
          labels: ['capa', 'line-2', 'capa'],
          customFields: { customfield_10050: 'run_01JF', customfield_10051: { value: 'High' } },
        }),
      ),
    );
    expect(result).toEqual({
      issueId: '10042',
      issueKey: 'QA-42',
      meta: {
        retrievedAt: '2026-12-10T12:00:00.000Z',
        principalUsed: 'APP',
        transport: 'FORGE_REMOTE',
        durationMs: 0,
        accessContext: 'APP_SERVICE_PRINCIPAL',
      },
    });
    expect(transport.calls).toHaveLength(1);
    expect(transport.calls[0]).toMatchObject({
      as: 'APP',
      request: { product: 'JIRA', method: 'POST', path: '/rest/api/3/issue' },
    });
    expect(transport.calls[0]?.request.body).toEqual({
      fields: {
        customfield_10050: 'run_01JF',
        customfield_10051: { value: 'High' },
        project: { id: '10000' },
        issuetype: { id: '10004' },
        summary: 'CAPA: torque check failed on line 2',
        description: { type: 'doc', version: 1, content: [] },
        labels: ['capa', 'line-2', `pos-ijb-${JOB_ID}`],
      },
      properties: [
        { key: 'procedureos', value: { intent: { jobId: JOB_ID, idempotencyKey: 'ik1:5f2b9c' } } },
      ],
    });
  });

  it('creates as the user without a connection rule', async () => {
    const { client, settle, transport } = jiraSetup(created);
    const result = await settle(client(asUser).createIssue(createRequest()));
    expect(result.meta).toMatchObject({ principalUsed: 'USER', accessContext: 'INVOKING_USER' });
    expect(transport.calls.map((c) => c.as)).toEqual(['USER']);
  });

  it('reports a 503 as not applied and retryable, sending once', async () => {
    const { client, failure, transport } = jiraSetup(respond(503));
    const error = await failure(client(asUser).createIssue(createRequest()));
    expect(failed(error)).toMatchObject({
      code: 'SOURCE_UNAVAILABLE',
      detail: { row: 'NOT_PROCESSED', writeOutcome: 'FAILED_RETRYABLE' },
    });
    expect(transport.calls).toHaveLength(1);
  });

  it('reports a request that never left as retryable', async () => {
    const { client, failure } = jiraSetup(connectRefused);
    const error = await failure(client(asJob).createIssue(createRequest()));
    expect(failed(error)).toMatchObject({ detail: { writeOutcome: 'FAILED_RETRYABLE' } });
  });

  it.each([
    ['a 500', respond(500)],
    ['a reset connection', socketReset],
    ['a timeout', hang],
    ['a 2xx body without the issue ID', json(201, { key: 'QA-42' })],
  ])('reports %s as EXTERNAL_RESULT_UNKNOWN without retrying', async (_name, reply) => {
    // Interactive, so a read would retry inline; a write never does.
    const { client, failure, transport } = jiraSetup(reply);
    const error = await failure(client(asUser).createIssue(createRequest()));
    expect(failed(error)).toMatchObject({
      code: 'EXTERNAL_RESULT_UNKNOWN',
      detail: { writeOutcome: 'UNKNOWN' },
    });
    expect(transport.calls).toHaveLength(1);
  });

  it('rejects invalid input before any I/O', async () => {
    const { client, failure, transport } = jiraSetup(created);
    const tooMany = <T>(n: number, make: (i: number) => T): T[] =>
      Array.from({ length: n }, (_, i) => make(i));
    const bad: JiraCreateIssue[] = [
      createRequest({ projectId: 'QA' }),
      createRequest({ issueTypeId: '10004 ' }),
      createRequest({ summary: '' }),
      createRequest({ summary: 'x'.repeat(256) }),
      createRequest({ summary: 'two\nlines' }),
      createRequest({ labels: ['has space'] }),
      createRequest({ labels: [''] }),
      createRequest({ labels: tooMany(51, (i) => `l${String(i)}`) }),
      createRequest({ customFields: { summary: 'x' } as unknown as CustomFields }),
      createRequest({ customFields: { customfield_x: 1 } as unknown as CustomFields }),
      createRequest({
        customFields: Object.fromEntries(tooMany(51, (i) => [`customfield_${String(i)}`, 1])),
      }),
      createRequest({ customFields: { customfield_1: 'x'.repeat(40_000) } }),
      createRequest({ description: 'x'.repeat(40_000) }),
      createRequest({ intent: { jobId: 'ijb_bad', idempotencyKey: 'k' } }),
      createRequest({ intent: { jobId: JOB_ID, idempotencyKey: '' } }),
      createRequest({ intent: { jobId: JOB_ID, idempotencyKey: 'has space' } }),
    ];
    const codes = [];
    for (const req of bad) {
      codes.push(failed(await failure(client(asJob).createIssue(req))));
    }
    expect(codes).toEqual(bad.map(() => ({ code: 'VALIDATION_FAILED', detail: {} })));
    expect(transport.calls).toEqual([]);
  });

  it('allows the app only under a connection rule and never for agents (S15-DR-017)', async () => {
    const { client, failure, transport } = jiraSetup(created);
    const calls = [
      callAs(PRINCIPALS.SYSTEM_JOB, 'WORK_ITEM_WRITE', 'APP'),
      callAs(PRINCIPALS.AGENT_ON_BEHALF_OF_USER, 'WORK_ITEM_WRITE', 'USER'),
      callAs(PRINCIPALS.AGENT_ON_BEHALF_OF_USER, 'WORK_ITEM_WRITE', 'APP', { workItemRule: RULE }),
    ];
    const codes = [];
    for (const call of calls) {
      codes.push(failed(await failure(client(call).createIssue(createRequest()))));
    }
    expect(codes.map((c) => (c as { code: string }).code)).toEqual([
      'FORBIDDEN',
      'FORBIDDEN',
      'FORBIDDEN',
    ]);
    expect(transport.calls).toEqual([]);
  });

  it('refuses to create under any other operation class', async () => {
    const { client, failure, transport } = jiraSetup(created);
    const error = await failure(
      client(callAs(PRINCIPALS.USER, 'DISPLAY_READ', 'USER')).createIssue(createRequest()),
    );
    expect(failed(error)).toMatchObject({ code: 'FORBIDDEN' });
    expect(transport.calls).toEqual([]);
  });
});

describe('intent lookup (design §6.4)', () => {
  it('renders the property, alias and label lookups, oldest first', () => {
    expect([
      jqlText(intentLookupJql(JOB_ID, 'PROPERTY')),
      jqlText(intentLookupJql(JOB_ID, 'ALIAS')),
      jqlText(intentLookupJql(JOB_ID, 'LABEL')),
    ]).toEqual([
      `issue.property[procedureos].intent.jobId = "${JOB_ID}" ORDER BY created ASC`,
      `posIntentJob = "${JOB_ID}" ORDER BY created ASC`,
      `labels = "pos-ijb-${JOB_ID}" ORDER BY created ASC`,
    ]);
    expect(intentFallbackLabel(JOB_ID)).toBe(`pos-ijb-${JOB_ID}`);
  });

  it('refuses a job ID that is not one', () => {
    expect(() => intentLookupJql('ijb_" OR 1=1', 'PROPERTY')).toThrow(GatewayError);
  });
});

describe('upsertRemoteLink', () => {
  const link: JiraRemoteLink = {
    globalId: 'procedureos:run=run_01JF0000000000000000000000',
    url: 'https://example.atlassian.net/jira/apps/x/y?run=run_01JF',
    title: 'ProcedureOS run: Line 2 changeover',
  };

  it('posts the link by globalId and returns its ID', async () => {
    const { client, settle, transport } = jiraSetup(json(201, { id: 10300, self: 'x' }));
    const result = await settle(
      client(asJob).upsertRemoteLink('10042', {
        ...link,
        iconUrl: 'https://cdn.example.com/i.png',
      }),
    );
    expect(result).toMatchObject({ remoteLinkId: '10300', meta: { principalUsed: 'APP' } });
    expect(transport.calls[0]?.request).toEqual({
      product: 'JIRA',
      method: 'POST',
      path: '/rest/api/3/issue/10042/remotelink',
      body: {
        globalId: link.globalId,
        application: { type: 'com.procedureos', name: 'ProcedureOS' },
        object: {
          url: link.url,
          title: link.title,
          icon: { url16x16: 'https://cdn.example.com/i.png', title: 'ProcedureOS' },
        },
      },
    });
  });

  it('leaves the icon out when none is given', async () => {
    const { client, settle, transport } = jiraSetup(json(200, { id: '10300' }));
    await settle(client(asUser).upsertRemoteLink('10042', link));
    expect(transport.calls[0]?.request.body).toMatchObject({
      object: { url: link.url, title: link.title },
    });
    expect(transport.calls[0]?.request.body).not.toHaveProperty('object.icon');
  });

  it('reports a lost response as EXTERNAL_RESULT_UNKNOWN', async () => {
    const { client, failure, transport } = jiraSetup(respond(502));
    const error = await failure(client(asJob).upsertRemoteLink('10042', link));
    expect(failed(error)).toMatchObject({ code: 'EXTERNAL_RESULT_UNKNOWN' });
    expect(transport.calls).toHaveLength(1);
  });

  it('rejects unsafe links before any I/O', async () => {
    const { client, failure, transport } = jiraSetup(json(201, { id: 1 }));
    const bad: [string, JiraRemoteLink][] = [
      ['QA-1', link],
      ['10042', { ...link, url: 'http://example.com/x' }],
      ['10042', { ...link, url: 'https://user:pw@example.com/x' }],
      ['10042', { ...link, url: 'https://127.0.0.1/x' }],
      ['10042', { ...link, url: 'https://intranet.local/x' }],
      ['10042', { ...link, iconUrl: 'javascript:alert(1)' }],
      ['10042', { ...link, title: '' }],
      ['10042', { ...link, title: 'a\u0000b' }],
      ['10042', { ...link, globalId: '' }],
      ['10042', { ...link, globalId: 'has space' }],
    ];
    const codes = [];
    for (const [issueId, candidate] of bad) {
      codes.push(failed(await failure(client(asJob).upsertRemoteLink(issueId, candidate))));
    }
    expect(codes).toEqual(bad.map(() => ({ code: 'VALIDATION_FAILED', detail: {} })));
    expect(transport.calls).toEqual([]);
  });
});

describe('issue properties', () => {
  const value = { intent: INTENT, reflection: { revision: 3, status: 'OPEN' } };

  it('writes the property with PUT, accepting an empty 2xx body', async () => {
    const { client, settle, transport } = jiraSetup(respond(200));
    const result = await settle(
      client(reflectAsJob).setIssueProperty('10042', JIRA_PROPERTY_KEY, value),
    );
    expect(result.meta).toMatchObject({ principalUsed: 'APP' });
    expect(transport.calls[0]?.request).toEqual({
      product: 'JIRA',
      method: 'PUT',
      path: '/rest/api/3/issue/10042/properties/procedureos',
      body: value,
    });
  });

  it('accepts 201 Created with a body too', async () => {
    const { client, settle } = jiraSetup(json(201, { anything: true }));
    const result = await settle(client(asUser).setIssueProperty('10042', 'procedureos', null));
    expect(result.meta).toMatchObject({ principalUsed: 'USER' });
  });

  it('reports a 503 as retryable and a 500 as unknown', async () => {
    const outcomes = [];
    for (const status of [503, 500]) {
      const { client, failure } = jiraSetup(respond(status));
      const error = await failure(client(asJob).setIssueProperty('10042', 'procedureos', value));
      outcomes.push(failed(error));
    }
    expect(outcomes).toMatchObject([
      { code: 'SOURCE_UNAVAILABLE', detail: { writeOutcome: 'FAILED_RETRYABLE' } },
      { code: 'EXTERNAL_RESULT_UNKNOWN', detail: { writeOutcome: 'UNKNOWN' } },
    ]);
  });

  it('rejects values over 32 KiB, other keys and bad issue IDs before any I/O', async () => {
    const { client, failure, transport } = jiraSetup(respond(200));
    const errors = [
      await failure(
        client(asJob).setIssueProperty('10042', 'procedureos', { blob: 'x'.repeat(33 * 1_024) }),
      ),
      await failure(client(asJob).setIssueProperty('10042', 'other' as 'procedureos', 1)),
      await failure(client(asJob).setIssueProperty('QA-42', 'procedureos', 1)),
      await failure(client(asJob).getIssueProperty('../10042', 'procedureos')),
    ];
    expect(errors.map(failed)).toEqual(
      errors.map(() => ({ code: 'VALIDATION_FAILED', detail: {} })),
    );
    expect(transport.calls).toEqual([]);
  });

  it('reads the stored value', async () => {
    const { client, settle, transport } = jiraSetup(
      json(200, { key: 'procedureos', value: { intent: INTENT } }),
    );
    const result = await settle(client(asJob).getIssueProperty('10042', 'procedureos'));
    expect(result).toMatchObject({ value: { intent: INTENT }, meta: { principalUsed: 'APP' } });
    expect(transport.calls[0]?.request).toEqual({
      product: 'JIRA',
      method: 'GET',
      path: '/rest/api/3/issue/10042/properties/procedureos',
    });
  });

  it('reads a 404 as no value, with meta', async () => {
    const { client, settle, time } = jiraSetup(async (request, options) => {
      await new Promise((resolve) =>
        time.schedule(() => {
          resolve(undefined);
        }, 40),
      );
      return respond(404)(request, options);
    });
    const result = await settle(client(asJob).getIssueProperty('10042', 'procedureos'));
    expect(result).toEqual({
      value: null,
      meta: {
        retrievedAt: '2026-12-10T12:00:00.040Z',
        principalUsed: 'APP',
        transport: 'FORGE_REMOTE',
        durationMs: 40,
        accessContext: 'APP_SERVICE_PRINCIPAL',
      },
    });
  });

  it('fails a body without a value as unavailable, not as no value', async () => {
    const { client, failure } = jiraSetup(json(200, { key: 'procedureos' }));
    const error = await failure(client(asJob).getIssueProperty('10042', 'procedureos'));
    expect(failed(error)).toMatchObject({
      code: 'SOURCE_UNAVAILABLE',
      detail: { row: 'BODY_INVALID', health: 'ERROR_COUNTED' },
    });
  });
});
