import type { Instant, ResolvedPrincipals, TenantId, Tx } from '@procedureos/contracts';
import { describe, expect, it } from 'vitest';
import { runParticipation } from './run-participation.js';
import type { RunParticipationDeps } from './run-participation.js';

const TX = {} as Tx;
const TENANT = 'tnt_1' as TenantId;
const AT = '2026-12-16T10:00:00.000Z' as Instant;

const mapping = (users: Record<string, boolean>): ResolvedPrincipals => ({
  mappingKey: 'k',
  status: 'RESOLVED',
  policyVersionId: 'pol',
  resolvedAt: AT,
  requiredPermissions: [],
  users: Object.entries(users).map(([accountId, active]) => ({
    accountId,
    via: 'DIRECT' as const,
    memberDecisionGrant: true,
    active,
  })),
  groups: [],
});

/** One run (`run_a`): holders, open pools, evidence awaiting review and past assessors. */
function world(overrides: Partial<Record<string, unknown>> = {}) {
  const mappings: Record<string, ResolvedPrincipals> = {
    'supplier-quality': mapping({ reviewer: true, inactive: false }),
    'role-mapping:supplier-quality': mapping({ reviewer: true, inactive: false }),
    'finance-approvers': mapping({ pooled: true }),
  };
  const resolved: string[] = [];
  const deps: RunParticipationDeps = {
    assignments: {
      participationOfRun: () =>
        Promise.resolve({ holders: ['approver'], openPoolKeys: ['finance-approvers'] }),
      openPoolKeys: () => Promise.resolve(['finance-approvers']),
      runIdsOfParticipant: (_tx, _t, accountId, poolKeys) =>
        Promise.resolve(
          accountId === 'approver' || poolKeys.includes('finance-approvers') ? ['run_a'] : [],
        ),
    },
    evidence: {
      reviewerBindings: () =>
        Promise.resolve([
          {
            id: 'evc_1',
            ref: 'evidence:containment@1',
            roleBinding: 'role-mapping:supplier-quality',
          },
          { id: 'evc_2', ref: 'evidence:identity@1', roleBinding: 'role-mapping:compliance' },
        ]),
      contractsAwaitingReview: () =>
        Promise.resolve((overrides['awaiting'] as string[] | undefined) ?? ['evc_1']),
      runIdsAwaitingReview: (_tx, _t, contractIds) =>
        Promise.resolve(contractIds.includes('evc_1') ? ['run_a'] : []),
      assessorsOfRun: () => Promise.resolve(['assessor']),
      runIdsAssessedBy: (_tx, _t, accountId) =>
        Promise.resolve(accountId === 'assessor' ? ['run_b'] : []),
    },
    roles: {
      resolve: (_tx, _t, key) => {
        resolved.push(key);
        return Promise.resolve(mappings[key] ?? { ...mapping({}), status: 'UNMAPPED' as const });
      },
    },
    clock: { now: () => AT },
  };
  return { participation: runParticipation(deps), resolved };
}

describe('run participation (S03 PARTICIPATING over S11 and S12)', () => {
  it('counts holders, open pool members, reviewers of pending evidence and past assessors', async () => {
    const { participation } = world();
    expect(await participation.participantsOf(TX, TENANT, 'run_a')).toEqual([
      'approver',
      'assessor',
      'pooled',
      'reviewer',
    ]);
  });

  it('drops the reviewers once no evidence of theirs awaits review', async () => {
    const { participation, resolved } = world({ awaiting: [] });
    expect(await participation.participantsOf(TX, TENANT, 'run_a')).toEqual([
      'approver',
      'assessor',
      'pooled',
    ]);
    expect(resolved).toEqual(['finance-approvers']);
  });

  it('skips inactive members and unmapped bindings', async () => {
    const { participation } = world({ awaiting: ['evc_1', 'evc_2'] });
    const participants = await participation.participantsOf(TX, TENANT, 'run_a');
    expect(participants).not.toContain('inactive');
    expect(participants).toContain('reviewer');
  });

  it('finds the same runs from the account side', async () => {
    const { participation } = world();
    expect(await participation.runIdsOf(TX, TENANT, 'approver')).toEqual(['run_a']);
    expect(await participation.runIdsOf(TX, TENANT, 'pooled')).toEqual(['run_a']);
    expect(await participation.runIdsOf(TX, TENANT, 'reviewer')).toEqual(['run_a']);
    expect(await participation.runIdsOf(TX, TENANT, 'assessor')).toEqual(['run_b']);
    expect(await participation.runIdsOf(TX, TENANT, 'inactive')).toEqual([]);
    expect(await participation.runIdsOf(TX, TENANT, 'stranger')).toEqual([]);
  });
});
