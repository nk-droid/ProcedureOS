import type { GatewayCall } from '@procedureos/atlassian-gateway';
import type { TrustedContext } from '@procedureos/contracts';
import { trustedContext } from '@procedureos/kernel/testing';
import { describe, expect, it } from 'vitest';
import { gatewayIssueVisibility } from './gateway-issue-visibility.js';

const user = trustedContext({});
const app: TrustedContext = { ...user, principal: { type: 'APP', reason: 'LIFECYCLE' } };

const IN_PROGRESS = { key: 'QR-101', statusName: 'In Progress', statusCategory: 'IN_PROGRESS' };

function jiraSeeing(visibleIds: readonly string[], calls: GatewayCall[] = []) {
  return (call: GatewayCall) => {
    calls.push(call);
    return {
      visibleIssueIds: (ids: readonly string[]) =>
        Promise.resolve({
          visible: ids
            .filter((id) => visibleIds.includes(id))
            .map((id) => ({ id, ...IN_PROGRESS })),
          meta: {},
        }),
    } as never;
  };
}

describe('gatewayIssueVisibility', () => {
  it('asks Jira as the signed-in user and keeps only the issues it returns', async () => {
    const calls: GatewayCall[] = [];
    const proof = gatewayIssueVisibility(jiraSeeing(['10101'], calls));
    const seen = await proof.visibleIssues(user, ['10101', '10102']);
    expect([...seen]).toEqual([['10101', IN_PROGRESS]]);
    expect(calls[0]).toMatchObject({ as: 'USER', operationClass: 'DISPLAY_READ' });
  });

  it('proves nothing for an app principal, an empty list or a gateway failure', async () => {
    const proof = gatewayIssueVisibility(jiraSeeing(['10101']));
    expect((await proof.visibleIssues(app, ['10101'])).size).toBe(0);
    expect((await proof.visibleIssues(user, [])).size).toBe(0);
    const failing = gatewayIssueVisibility(() => ({
      visibleIssueIds: () => Promise.reject(new Error('down')),
    }));
    expect((await failing.visibleIssues(user, ['10101'])).size).toBe(0);
  });
});
