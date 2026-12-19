import { GatewayError } from '@procedureos/atlassian-gateway';
import type { Instant } from '@procedureos/contracts';
import { trustedContext } from '@procedureos/kernel/testing';
import { describe, expect, it } from 'vitest';
import type { PageReadAccess } from '../ports/confluence-source.port.js';
import { ViewerAccessService } from './viewer-access.js';

const at = (seconds: number) =>
  new Date(Date.UTC(2026, 11, 16, 9, 0, seconds)).toISOString() as Instant;

function confluence(...answers: (PageReadAccess | Error)[]) {
  const calls: string[] = [];
  return {
    calls,
    checkPageReadAccess(_ctx: unknown, _as: unknown, pageId: string): Promise<PageReadAccess> {
      calls.push(pageId);
      const answer = answers.shift() ?? 'ALLOWED';
      return answer instanceof Error ? Promise.reject(answer) : Promise.resolve(answer);
    },
  };
}

const viewer = trustedContext();

describe('ViewerAccessService (S04-DR-131)', () => {
  it('asks once per page and viewer within 60 s, then asks again', async () => {
    const port = confluence('ALLOWED', 'DENIED');
    const access = new ViewerAccessService(port);
    expect(await access.canRead(viewer, '1', at(0))).toBe(true);
    expect(await access.canRead(viewer, '1', at(59))).toBe(true);
    expect(port.calls).toEqual(['1']);
    expect(await access.canRead(viewer, '1', at(61))).toBe(false);
    expect(port.calls).toEqual(['1', '1']);
  });

  it('keeps viewers and pages apart', async () => {
    const port = confluence('ALLOWED', 'DENIED', 'NOT_FOUND');
    const access = new ViewerAccessService(port);
    expect(await access.canRead(viewer, '1', at(0))).toBe(true);
    const other = trustedContext({ principal: { type: 'USER', accountId: 'account-0002' } });
    expect(await access.canRead(other, '1', at(0))).toBe(false);
    expect(await access.canRead(viewer, '2', at(0))).toBe(false);
    expect(port.calls).toEqual(['1', '1', '2']);
  });

  it('fails closed without caching on errors, and for a missing user token', async () => {
    const port = confluence(new GatewayError('SOURCE_UNAVAILABLE'), 'ALLOWED');
    const access = new ViewerAccessService(port);
    expect(await access.canRead(viewer, '1', at(0))).toBe(false);
    expect(await access.canRead(viewer, '1', at(1))).toBe(true);
    const agent = trustedContext({
      principal: {
        type: 'AGENT_ON_BEHALF_OF_USER',
        accountId: 'account-0001',
        agent: 'ROVO',
        toolKey: 't',
      },
    } as never);
    // An agent acts for its user with that user's token: the same answer as the user's.
    expect(await access.canRead(agent, '1', at(1))).toBe(true);
    expect(
      await access.canRead(
        trustedContext({ ...agent, tokens: { user: false, app: true } }),
        '2',
        at(1),
      ),
    ).toBe(false);
    expect(
      await access.canRead(trustedContext({ tokens: { user: false, app: true } }), '1', at(1)),
    ).toBe(false);
    expect(port.calls).toEqual(['1', '1']);
  });

  it('evicts the least recently used answer and drops an account on request', async () => {
    const port = confluence();
    const access = new ViewerAccessService(port, { maxEntries: 2 });
    await access.canRead(viewer, '1', at(0));
    await access.canRead(viewer, '2', at(0));
    await access.canRead(viewer, '1', at(1));
    await access.canRead(viewer, '3', at(1));
    await access.canRead(viewer, '1', at(2));
    expect(port.calls).toEqual(['1', '2', '3']);
    await access.canRead(viewer, '2', at(2));
    expect(port.calls).toEqual(['1', '2', '3', '2']);
    access.invalidateAccount(viewer.tenantId, 'account-0001');
    await access.canRead(viewer, '1', at(3));
    expect(port.calls).toEqual(['1', '2', '3', '2', '1']);
  });
});
