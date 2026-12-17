import { GatewayError } from '@procedureos/atlassian-gateway';
import type { GatewayCall } from '@procedureos/atlassian-gateway';
import type { Instant, TrustedContext } from '@procedureos/contracts';
import { describe, expect, it } from 'vitest';
import { IssueSecurityCheckError } from '../../ports/issue-security.port.js';
import { gatewayIssueSecurityCheck } from './gateway-issue-security.js';
import type { IssueSecurityJiraClients } from './gateway-issue-security.js';

/** T05-016 thin: the attestation's issue-security check over the gateway. */

const NOW = '2026-12-18T10:00:00.000Z' as Instant;
const clock = { now: () => NOW };
const admin = {
  principal: { type: 'USER', accountId: 'acc-admin' },
  tenantId: 'tnt_01JF0000000000000000000000',
} as unknown as TrustedContext;
const job = {
  principal: { type: 'SYSTEM_JOB', jobType: 'probe' },
  tenantId: 'tnt_01JF0000000000000000000000',
} as unknown as TrustedContext;

type Upstream = {
  readonly project?: (key: string) => Promise<string>;
  readonly security?: (projectId: string) => Promise<'NONE' | 'PRESENT'>;
};

function fakeJira(upstream: Upstream) {
  const calls: GatewayCall[] = [];
  const jira: IssueSecurityJiraClients = (call) => {
    calls.push(call);
    return {
      getProject: async (key) => ({
        project: {
          id: await (upstream.project ?? (() => Promise.resolve('10234')))(key),
          key,
          name: 'Quality',
          projectTypeKey: 'software',
        },
        meta: {} as never,
      }),
      getProjectIssueSecurity: async (projectId) => ({
        scheme: await (upstream.security ?? (() => Promise.resolve('NONE' as const)))(projectId),
        meta: {} as never,
      }),
    };
  };
  return { jira, calls };
}

const failureOf = async (promise: Promise<unknown>) => {
  try {
    await promise;
  } catch (error) {
    return error instanceof IssueSecurityCheckError ? error.code : error;
  }
  return 'resolved';
};

describe('gatewayIssueSecurityCheck', () => {
  it('resolves each project as the user and reports its scheme', async () => {
    const { jira, calls } = fakeJira({
      security: (id) => Promise.resolve(id === '10234' ? 'NONE' : 'PRESENT'),
      project: (key) => Promise.resolve(key === 'NSQ' ? '10234' : '10300'),
    });
    const result = await gatewayIssueSecurityCheck({ jira, clock }).check(admin, ['NSQ', 'HR']);
    expect(result).toEqual({
      NSQ: { projectId: '10234', scheme: 'NONE' },
      HR: { projectId: '10300', scheme: 'PRESENT' },
    });
    expect(calls).toHaveLength(1);
    expect(calls[0]).toMatchObject({
      as: 'USER',
      operationClass: 'CONTEXT_RESOLUTION_INTERACTIVE',
      deadlineAt: '2026-12-18T10:00:04.000Z',
    });
  });

  it('is JIRA_ADMIN_REQUIRED when Jira refuses a non-administrator', async () => {
    const { jira } = fakeJira({
      security: () => Promise.reject(new GatewayError('SOURCE_ACCESS_DENIED')),
    });
    expect(await failureOf(gatewayIssueSecurityCheck({ jira, clock }).check(admin, ['NSQ']))).toBe(
      'JIRA_ADMIN_REQUIRED',
    );
  });

  it('is PROJECT_NOT_FOUND for a project the user cannot find', async () => {
    const { jira } = fakeJira({ project: () => Promise.reject(new GatewayError('NOT_FOUND')) });
    expect(await failureOf(gatewayIssueSecurityCheck({ jira, clock }).check(admin, ['NSQ']))).toBe(
      'PROJECT_NOT_FOUND',
    );
  });

  it('is UNAVAILABLE when Jira cannot answer, never "none"', async () => {
    const { jira } = fakeJira({
      security: () => Promise.reject(new GatewayError('SOURCE_UNAVAILABLE')),
    });
    expect(await failureOf(gatewayIssueSecurityCheck({ jira, clock }).check(admin, ['NSQ']))).toBe(
      'UNAVAILABLE',
    );
  });

  it('checks only for a signed-in user', async () => {
    const { jira, calls } = fakeJira({});
    expect(await failureOf(gatewayIssueSecurityCheck({ jira, clock }).check(job, ['NSQ']))).toBe(
      'JIRA_ADMIN_REQUIRED',
    );
    expect(calls).toEqual([]);
  });
});
