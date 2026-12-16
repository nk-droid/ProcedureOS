import type { TrustedContext } from '@procedureos/contracts';
import { DomainRejection } from '@procedureos/kernel';
import { describe, expect, it } from 'vitest';
import { evaluateSodGate } from './gates/sod-gate.js';
import { requireUserPrincipal } from './principal-policy.js';
import type { AuthorizationPort } from '../ports/authorization.js';

/** S09-AC-007 (principals) and S09-AC-008 (publisher-contributor), procedure/principalPolicy. */
const ctxOf = (principal: TrustedContext['principal']) =>
  ({ principal, receivedAt: '2026-12-16T12:00:00.000Z' }) as unknown as TrustedContext;
const user = ctxOf({ type: 'USER', accountId: 'u-1' });

const authz = (allowed: boolean | Error): AuthorizationPort => ({
  evaluateSod: () =>
    allowed instanceof Error ? Promise.reject(allowed) : Promise.resolve({ allowed }),
  hasRoleMapping: () => Promise.resolve(true),
});
const input = (over: Partial<Parameters<typeof evaluateSodGate>[0]> = {}) => ({
  ctx: user,
  authorization: authz(true),
  versionId: 'pv_1',
  publisherAccountId: 'u-1',
  contributors: ['u-2'],
  publisherMayBeContributor: false,
  ...over,
});

describe('requireUserPrincipal', () => {
  it('returns the account of a user', () => {
    expect(requireUserPrincipal(user)).toBe('u-1');
  });

  it.each([
    { type: 'AGENT_ON_BEHALF_OF_USER', accountId: 'u-1', agent: 'COPILOT', toolKey: 't' },
    { type: 'APP', reason: 'LIFECYCLE' },
    { type: 'SYSTEM_JOB', jobKey: 'j' },
  ] as unknown as TrustedContext['principal'][])('refuses %o with FORBIDDEN', (principal) => {
    let caught: unknown;
    try {
      requireUserPrincipal(ctxOf(principal));
    } catch (error) {
      caught = error;
    }
    expect(caught).toBeInstanceOf(DomainRejection);
    expect((caught as DomainRejection).code).toBe('FORBIDDEN');
  });
});

describe('evaluateSodGate', () => {
  it('passes when the publisher did not contribute and IF-09 allows', async () => {
    expect((await evaluateSodGate(input())).result.status).toBe('PASS');
  });

  it('fails a contributor publishing under the default policy, without asking IF-09 to allow', async () => {
    const out = await evaluateSodGate(input({ contributors: ['u-1', 'u-2'] }));
    expect(out.result).toMatchObject({ gate: 'GATE_SOD_PUBLISHER_CONTRIBUTOR', status: 'FAIL' });
    expect(out.blockedBy).toBe('LOCAL_POLICY');
  });

  it('lets a contributor publish only when the policy allows it and IF-09 agrees', async () => {
    const policy = { contributors: ['u-1'], publisherMayBeContributor: true };
    expect((await evaluateSodGate(input(policy))).result.status).toBe('PASS');
    const out = await evaluateSodGate(input({ ...policy, authorization: authz(false) }));
    expect([out.result.status, out.blockedBy]).toEqual(['FAIL', 'IF09']);
  });

  it('reports an IF-09 refusal as the blocking source', async () => {
    const out = await evaluateSodGate(input({ authorization: authz(false) }));
    expect([out.result.status, out.blockedBy]).toEqual(['FAIL', 'IF09']);
  });

  it('fails closed with DEPENDENCY_UNAVAILABLE when IF-09 errors or is absent', async () => {
    for (const authorization of [authz(new Error('down')), undefined]) {
      await expect(evaluateSodGate(input({ authorization }))).rejects.toMatchObject({
        code: 'DEPENDENCY_UNAVAILABLE',
      });
    }
  });
});
