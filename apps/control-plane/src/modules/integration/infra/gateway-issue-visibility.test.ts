import type { GatewayCall } from '@procedureos/atlassian-gateway';
import type { TrustedContext } from '@procedureos/contracts';
import { trustedContext } from '@procedureos/kernel/testing';
import { describe, expect, it } from 'vitest';
import { gatewayIssueVisibility } from './gateway-issue-visibility.js';

const user = trustedContext({});
const app: TrustedContext = { ...user, principal: { type: 'APP', reason: 'LIFECYCLE' } };

function jiraSeeing(visibleIds: readonly string[], calls: GatewayCall[] = []) {
  return (call: GatewayCall) => {
    calls.push(call);
    return {
      visibleIssueIds: (ids: readonly string[]) =>
        Promise.resolve({
          visible: ids.filter((id) => visibleIds.includes(id)).map((id) => ({ id })),
          meta: {},
        }),
    } as never;
  };
}

describe('gatewayIssueVisibility', () => {
  it('asks Jira as the signed-in user and keeps only the issues it returns', async () => {
    const calls: GatewayCall[] = [];
    const proof = gatewayIssueVisibility(jiraSeeing(['10101'], calls));
    const seen = await proof.visibleIssueIds(user, ['10101', '10102']);
    expect([...seen]).toEqual(['10101']);
    expect(calls[0]).toMatchObject({ as: 'USER', operationClass: 'DISPLAY_READ' });
  });

  it('proves nothing for an app principal, an empty list or a gateway failure', async () => {
    const proof = gatewayIssueVisibility(jiraSeeing(['10101']));
    expect((await proof.visibleIssueIds(app, ['10101'])).size).toBe(0);
    expect((await proof.visibleIssueIds(user, [])).size).toBe(0);
    const failing = gatewayIssueVisibility(() => ({
      visibleIssueIds: () => Promise.reject(new Error('down')),
    }));
    expect((await failing.visibleIssueIds(user, ['10101'])).size).toBe(0);
  });
});
