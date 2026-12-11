import { createGatewayCore, createJiraClient } from '@procedureos/atlassian-gateway';
import type {
  AtlassianTransport,
  TransportRequest,
  TransportResponse,
  TransportSendOptions,
} from '@procedureos/atlassian-gateway';
import { FixedClock, trustedContext } from '@procedureos/kernel/testing';
import { describe, expect, it } from 'vitest';
import { SiteAdminCheckUnavailableError } from '../app/commands/claim-tenant-administration.js';
import { GatewaySiteAdminCheck } from './site-admin-check.js';

const CTX = trustedContext({ principal: { type: 'USER', accountId: 'acc-installer' } });

/** Answers every request with `status` and `body`; records what it was asked to send. */
function setup(status: number, body?: unknown) {
  const calls: { request: TransportRequest; options: TransportSendOptions }[] = [];
  const transport: AtlassianTransport = {
    kind: 'FORGE_REMOTE',
    send(request, options) {
      calls.push({ request, options });
      const bytes = body === undefined ? null : new TextEncoder().encode(JSON.stringify(body));
      const response: TransportResponse = {
        status,
        headers: { get: () => null },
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
      return Promise.resolve(response);
    },
  };
  const clock = new FixedClock('2026-12-11T10:00:00.000Z');
  const core = createGatewayCore({ transport, clock });
  const check = new GatewaySiteAdminCheck({
    jira: (call) => createJiraClient({ core, clock }, call),
    clock,
  });
  return { check, calls };
}

const permissions = (administer: boolean, systemAdmin: boolean) => ({
  permissions: {
    ADMINISTER: { havePermission: administer },
    SYSTEM_ADMIN: { havePermission: systemAdmin },
  },
});

async function reasonOf(check: Promise<boolean>): Promise<string> {
  const error: unknown = await check.catch((e: unknown) => e);
  expect(error).toBeInstanceOf(SiteAdminCheckUnavailableError);
  return (error as SiteAdminCheckUnavailableError).reason;
}

describe('GatewaySiteAdminCheck (T03-016)', () => {
  it("asks Jira for the caller's global permissions, as the caller", async () => {
    const { check, calls } = setup(200, permissions(true, false));
    expect(await check.isSiteOrProductAdmin(CTX)).toBe(true);
    const [call] = calls;
    expect(call?.request).toMatchObject({ method: 'GET', path: '/rest/api/3/mypermissions' });
    expect(call?.options.as).toBe('USER');
    expect(call?.options.ctx.principal).toEqual(CTX.principal);
  });

  it('accepts a Jira system administrator, and no one else', async () => {
    expect(await setup(200, permissions(false, true)).check.isSiteOrProductAdmin(CTX)).toBe(true);
    expect(await setup(200, permissions(false, false)).check.isSiteOrProductAdmin(CTX)).toBe(false);
  });

  it('reports a missing user token without asking Atlassian', async () => {
    const { check, calls } = setup(200, permissions(true, false));
    const noUserToken = { ...CTX, tokens: { user: false, app: true } };
    expect(await reasonOf(check.isSiteOrProductAdmin(noUserToken))).toBe('NO_USER_TOKEN');
    expect(calls).toEqual([]);
  });

  it('reports Atlassian unavailable on any other failure', async () => {
    expect(await reasonOf(setup(503).check.isSiteOrProductAdmin(CTX))).toBe(
      'ATLASSIAN_UNAVAILABLE',
    );
  });
});
