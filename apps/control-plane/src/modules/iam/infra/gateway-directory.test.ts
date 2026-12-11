import { GatewayError, createGatewayCore, createJiraClient } from '@procedureos/atlassian-gateway';
import type {
  AtlassianTransport,
  TransportRequest,
  TransportResponse,
  TransportSendOptions,
} from '@procedureos/atlassian-gateway';
import type { Instant, TenantId } from '@procedureos/contracts';
import { FixedClock, trustedContext } from '@procedureos/kernel/testing';
import { describe, expect, it } from 'vitest';
import {
  GatewayDirectorySource,
  GatewayGroupMemberSource,
  GatewayPrincipalSearch,
  expansionCall,
} from './gateway-directory.js';

const TENANT: TenantId = 'tnt_01JF0000000000000000000001';
const USER_CTX = trustedContext({
  tenantId: TENANT,
  principal: { type: 'USER', accountId: 'acc-1' },
});

type Reply = { status: number; body?: unknown; headers?: Record<string, string> };

function response({ status, body, headers = {} }: Reply): TransportResponse {
  const lower = new Map(Object.entries(headers).map(([k, v]) => [k.toLowerCase(), v]));
  const bytes = body === undefined ? null : new TextEncoder().encode(JSON.stringify(body));
  return {
    status,
    headers: { get: (name) => lower.get(name.toLowerCase()) ?? null },
    body:
      bytes === null
        ? null
        : new ReadableStream<Uint8Array>({
            start(controller) {
              controller.enqueue(bytes);
              controller.close();
            },
          }),
  };
}

/** Plays `replies` in order, then repeats the last; records what it was asked to send. */
class ScriptedTransport implements AtlassianTransport {
  readonly kind = 'FORGE_REMOTE' as const;
  readonly calls: { request: TransportRequest; options: TransportSendOptions }[] = [];
  readonly #replies: Reply[];

  constructor(replies: Reply[]) {
    this.#replies = replies;
  }

  send(request: TransportRequest, options: TransportSendOptions): Promise<TransportResponse> {
    this.calls.push({ request, options });
    const reply = this.#replies.length > 1 ? this.#replies.shift() : this.#replies[0];
    return reply === undefined
      ? Promise.reject(new Error('no scripted reply'))
      : Promise.resolve(response(reply));
  }
}

function setup(replies: Reply[]) {
  const clock = new FixedClock('2026-12-11T10:00:00.000Z');
  const transport = new ScriptedTransport(replies);
  const core = createGatewayCore({ transport, clock });
  const waits: number[] = [];
  const source = new GatewayDirectorySource({
    jira: (call) => createJiraClient({ core, clock }, call),
    clock,
    sleep: (ms) => {
      waits.push(ms);
      return Promise.resolve();
    },
  });
  return { source, transport, waits };
}

const GROUPS: Reply = {
  status: 200,
  body: [
    { name: 'Finance', groupId: 'grp-finance' },
    { name: 'Quality', groupId: 'grp-quality' },
  ],
};
const rateLimited = (retryAfter: string): Reply => ({
  status: 429,
  headers: { 'retry-after': retryAfter },
});

describe('GatewayDirectorySource (T03-015)', () => {
  it('reads a user’s groups by ID as the app under IDENTITY_LOOKUP', async () => {
    const { source, transport } = setup([GROUPS]);
    expect(await source.groupsOf(USER_CTX, 'acc-1')).toEqual({
      groupIds: ['grp-finance', 'grp-quality'],
      truncated: false,
    });
    const [call] = transport.calls;
    expect(call?.request).toMatchObject({
      product: 'JIRA',
      method: 'GET',
      path: '/rest/api/3/user/groups',
      query: { accountId: 'acc-1' },
    });
    // The acting user's token is never used: the directory asks as the app.
    expect(call?.options.as).toBe('APP');
    expect(call?.options.ctx).toMatchObject({
      tenantId: TENANT,
      cloudId: USER_CTX.cloudId,
      correlationId: USER_CTX.correlationId,
      principal: { type: 'APP', reason: 'SCHEDULED_RECONCILIATION' },
      tokens: { user: false },
    });
  });

  it('reads an account’s type and status, without a name as the app', async () => {
    const { source } = setup([
      {
        status: 200,
        body: { accountId: 'acc-1', accountType: 'atlassian', active: true, displayName: 'Ann' },
      },
    ]);
    expect(await source.profileOf(USER_CTX, 'acc-1')).toEqual({
      accountType: 'atlassian',
      active: true,
    });
  });

  it('answers null for an account Atlassian does not know', async () => {
    const { source } = setup([{ status: 404 }]);
    expect(await source.profileOf(USER_CTX, 'acc-gone')).toBeNull();
  });

  it('waits out a Retry-After of at most 1 s once, then asks again', async () => {
    const { source, transport, waits } = setup([rateLimited('1'), GROUPS]);
    expect((await source.groupsOf(USER_CTX, 'acc-1')).groupIds).toHaveLength(2);
    expect([waits, transport.calls.length]).toEqual([[1_000], 2]);
  });

  it('retries only once', async () => {
    const { source, transport, waits } = setup([rateLimited('0'), rateLimited('0'), GROUPS]);
    const error: unknown = await source.groupsOf(USER_CTX, 'acc-1').catch((e: unknown) => e);
    expect(error).toBeInstanceOf(GatewayError);
    expect((error as GatewayError).code).toBe('RATE_LIMITED');
    expect([waits, transport.calls.length]).toEqual([[0], 2]);
  });

  it('fails at once on a longer Retry-After or any other failure', async () => {
    const long = setup([rateLimited('2'), GROUPS]);
    await expect(long.source.groupsOf(USER_CTX, 'acc-1')).rejects.toMatchObject({
      code: 'RATE_LIMITED',
    });
    expect([long.waits, long.transport.calls.length]).toEqual([[], 1]);

    const down = setup([{ status: 503 }, GROUPS]);
    await expect(down.source.groupsOf(USER_CTX, 'acc-1')).rejects.toMatchObject({
      code: 'SOURCE_UNAVAILABLE',
    });
    expect([down.waits, down.transport.calls.length]).toEqual([[], 1]);
  });
});

describe('GatewayGroupMemberSource (T03-017)', () => {
  const page = (values: unknown[], isLast: boolean): Reply => ({
    status: 200,
    body: { startAt: 0, maxResults: 50, isLast, values },
  });
  const m1 = { accountId: 'acc-m1', accountType: 'atlassian', active: true, displayName: 'M One' };

  function members(replies: Reply[]) {
    const clock = new FixedClock('2026-12-11T10:00:00.000Z');
    const transport = new ScriptedTransport(replies);
    const core = createGatewayCore({ transport, clock });
    const source = new GatewayGroupMemberSource({
      jira: (call) => createJiraClient({ core, clock }, call),
      clock,
    });
    return { source, transport };
  }

  it('lists a group as the asking user, names included', async () => {
    const { source, transport } = members([page([m1], true)]);
    expect(await source.membersOf(USER_CTX, 'grp-finance')).toEqual({
      members: [m1],
      truncated: false,
    });
    const [call] = transport.calls;
    expect(call?.request).toMatchObject({
      path: '/rest/api/3/group/member',
      query: { groupId: 'grp-finance', startAt: '0', includeInactiveUsers: 'false' },
    });
    expect(call?.options.as).toBe('USER');
    expect(call?.options.ctx.principal).toEqual(USER_CTX.principal);
  });

  it('lists as the app, without names, for an app principal', async () => {
    const appCtx = trustedContext({
      tenantId: TENANT,
      principal: { type: 'APP', reason: 'SCHEDULED_RECONCILIATION' },
    });
    expect(expansionCall(appCtx, '2026-12-11T10:00:05.000Z' as Instant)).toMatchObject({
      operationClass: 'IDENTITY_LOOKUP',
      as: 'APP',
    });
    const { source, transport } = members([page([m1], true)]);
    expect(await source.membersOf(appCtx, 'grp-finance')).toEqual({
      members: [{ accountId: 'acc-m1', accountType: 'atlassian', active: true }],
      truncated: false,
    });
    expect(transport.calls[0]?.options.as).toBe('APP');
  });

  it('flags a listing that stopped before the last page', async () => {
    const { source } = members([page([m1], false), page([], false)]);
    expect(await source.membersOf(USER_CTX, 'grp-finance')).toMatchObject({ truncated: true });
  });

  it('lets a failure through for the resolver to report PARTIAL', async () => {
    const { source } = members([{ status: 503 }]);
    await expect(source.membersOf(USER_CTX, 'grp-finance')).rejects.toBeInstanceOf(GatewayError);
  });
});

describe('GatewayPrincipalSearch (T03-013)', () => {
  function search(replies: Reply[]) {
    const clock = new FixedClock('2026-12-11T10:00:00.000Z');
    const transport = new ScriptedTransport(replies);
    const core = createGatewayCore({ transport, clock });
    const source = new GatewayPrincipalSearch({
      jira: (call) => createJiraClient({ core, clock }, call),
      clock,
    });
    return { source, transport };
  }

  it('finds groups by name as the asking user', async () => {
    const { source, transport } = search([
      { status: 200, body: { groups: [{ name: 'Finance', groupId: 'grp-finance' }] } },
    ]);
    expect(await source.findGroups(USER_CTX, 'fin', 5)).toEqual([
      { groupId: 'grp-finance', displayName: 'Finance' },
    ]);
    const [call] = transport.calls;
    expect(call?.request).toMatchObject({
      path: '/rest/api/3/groups/picker',
      query: { query: 'fin', maxResults: '5' },
    });
    expect(call?.options.as).toBe('USER');
    expect(call?.options.ctx.principal).toEqual(USER_CTX.principal);
  });

  it('looks an account up as the asking user, null when Atlassian does not know it', async () => {
    const ann = {
      accountId: 'acc-ann',
      accountType: 'atlassian',
      active: true,
      displayName: 'Ann',
    };
    const found = search([{ status: 200, body: ann }]);
    expect(await found.source.findUser(USER_CTX, 'acc-ann')).toEqual(ann);
    expect(found.transport.calls[0]?.options.as).toBe('USER');

    const unknown = search([{ status: 404 }]);
    expect(await unknown.source.findUser(USER_CTX, 'acc-gone')).toBeNull();
  });

  it('asks nothing without the user token', async () => {
    const { source, transport } = search([{ status: 200, body: { groups: [] } }]);
    const noUserToken = { ...USER_CTX, tokens: { user: false, app: true } };
    await expect(source.findGroups(noUserToken, 'fin', 5)).rejects.toMatchObject({
      detail: { policyReason: 'NO_USER_TOKEN' },
    });
    expect(transport.calls).toEqual([]);
  });
});
