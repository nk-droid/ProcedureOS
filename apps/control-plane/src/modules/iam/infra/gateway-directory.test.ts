import { GatewayError, createGatewayCore, createJiraClient } from '@procedureos/atlassian-gateway';
import type {
  AtlassianTransport,
  TransportRequest,
  TransportResponse,
  TransportSendOptions,
} from '@procedureos/atlassian-gateway';
import type { TenantId } from '@procedureos/contracts';
import { FixedClock, trustedContext } from '@procedureos/kernel/testing';
import { describe, expect, it } from 'vitest';
import { GatewayDirectorySource } from './gateway-directory.js';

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
