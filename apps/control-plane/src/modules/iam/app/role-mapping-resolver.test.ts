import type { Instant, TenantId, TrustedContext, Tx } from '@procedureos/contracts';
import { KernelError } from '@procedureos/kernel';
import { trustedContext } from '@procedureos/kernel/testing';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type {
  CompiledMapping,
  CompiledMappingMember,
  CompiledPolicy,
} from '../domain/evaluator/compiled-policy.js';
import type { DirectoryRecord } from '../infra/directory-repository.js';
import { MAX_EXPANDED_GROUPS, RoleMappingResolver } from './role-mapping-resolver.js';
import type {
  GroupMemberList,
  GroupMemberSource,
  RoleMappingResolutionEvent,
} from './role-mapping-resolver.js';

/** `tenant_users` and the members' cached names in memory: the repository is mocked. */
const repo = vi.hoisted(() => ({
  records: new Map<string, DirectoryRecord>(),
  names: new Map<string, string>(),
  reads: [] as string[][],
}));

vi.mock('../infra/directory-repository.js', () => ({
  readDirectoryRecords: (_tx: Tx, _tenantId: TenantId, accountIds: readonly string[]) => {
    repo.reads.push([...accountIds]);
    return Promise.resolve(new Map([...repo.records].filter(([id]) => accountIds.includes(id))));
  },
  readMemberDisplayNames: () => Promise.resolve(repo.names),
}));

const TX = Object.freeze({}) as Tx;
const TENANT: TenantId = 'tnt_01JF0000000000000000000001';
const AT = '2026-12-11T10:00:00.000Z' as Instant;
const EARLIER = '2026-12-01T00:00:00.000Z' as Instant;
const LATER = '2026-12-31T00:00:00.000Z' as Instant;
const CTX: TrustedContext = trustedContext({ tenantId: TENANT });
const F = '557058:f';
const G = 'grp-finance';

type Member = {
  readonly user?: string;
  readonly group?: string;
  readonly grant?: boolean;
  readonly validFrom?: Instant;
  readonly validUntil?: Instant | null;
};

const member = (m: Member): CompiledMappingMember => ({
  principal:
    m.group === undefined ? { type: 'USER', id: m.user ?? F } : { type: 'GROUP', id: m.group },
  scope: { kind: 'TENANT' },
  memberDecisionGrant: m.grant ?? false,
  validFrom: m.validFrom ?? EARLIER,
  validUntil: m.validUntil ?? null,
});

const financeApprovers = (members: readonly Member[]): CompiledMapping => ({
  id: 'rmp_01JF0000000000000000000001',
  key: 'finance-approvers',
  requiredPermissions: ['approval.decide'],
  members: members.map(member),
});

const policyOf = (mappings: readonly CompiledMapping[]): CompiledPolicy => ({
  tenantId: TENANT,
  versionId: 'apv_01JF0000000000000000000007',
  versionNo: 7,
  userGrants: new Map(),
  groupGrants: new Map(),
  mappings: new Map(mappings.map((m) => [m.key, m])),
  sodPolicies: [],
});

/** Scripted group listings; a missing group fails like an unavailable gateway. */
function scriptedGroups(lists: Record<string, GroupMemberList>) {
  const calls: string[] = [];
  let inFlight = 0;
  let maxInFlight = 0;
  const source: GroupMemberSource = {
    async membersOf(_ctx, groupId) {
      calls.push(groupId);
      inFlight += 1;
      maxInFlight = Math.max(maxInFlight, inFlight);
      await Promise.resolve();
      inFlight -= 1;
      const list = lists[groupId];
      if (list === undefined) throw new Error('SOURCE_UNAVAILABLE');
      return list;
    },
  };
  return { source, calls, maxInFlight: () => maxInFlight };
}

const listed = (accountIds: readonly string[], truncated = false): GroupMemberList => ({
  members: accountIds.map((accountId) => ({ accountId, accountType: 'atlassian', active: true })),
  truncated,
});

function setup(policy: CompiledPolicy | null, groups?: GroupMemberSource) {
  const events: RoleMappingResolutionEvent[] = [];
  const withReadTx = vi.fn((_ctx: TrustedContext, fn: (tx: Tx) => Promise<unknown>) => fn(TX));
  const resolver = new RoleMappingResolver({
    db: { withReadTx: withReadTx as never },
    policies: { cached: () => Promise.resolve({ status: 'ACTIVE', policy }) },
    ...(groups === undefined ? {} : { groups }),
    onResolution: (event) => events.push(event),
  });
  return { resolver, events, withReadTx };
}

beforeEach(() => {
  repo.records.clear();
  repo.names.clear();
  repo.reads.length = 0;
});

describe('resolveRoleMapping (S03 design §5.6, S03-DR-038)', () => {
  it('resolves direct users and groups valid at `at`', async () => {
    const { resolver, events } = setup(
      policyOf([financeApprovers([{ user: F }, { group: G, grant: true }])]),
    );
    expect(await resolver.resolveRoleMapping(CTX, 'finance-approvers', AT)).toEqual({
      mappingKey: 'finance-approvers',
      mappingId: 'rmp_01JF0000000000000000000001',
      status: 'RESOLVED',
      policyVersionId: 'apv_01JF0000000000000000000007',
      resolvedAt: AT,
      requiredPermissions: ['approval.decide'],
      users: [{ accountId: F, via: 'DIRECT', memberDecisionGrant: false, active: true }],
      groups: [{ groupId: G, memberDecisionGrant: true, expanded: false, truncated: false }],
    });
    expect(events).toEqual([{ status: 'RESOLVED', expanded: false }]);
  });

  it('is UNMAPPED for an unknown key and for a tenant without a policy', async () => {
    const unknown = setup(policyOf([financeApprovers([{ user: F }])]));
    expect(await unknown.resolver.resolveRoleMapping(CTX, 'compliance', AT)).toEqual({
      mappingKey: 'compliance',
      status: 'UNMAPPED',
      policyVersionId: 'apv_01JF0000000000000000000007',
      resolvedAt: AT,
      requiredPermissions: [],
      users: [],
      groups: [],
    });
    const none = setup(null);
    expect(await none.resolver.resolveRoleMapping(CTX, 'finance-approvers', AT)).toMatchObject({
      status: 'UNMAPPED',
      policyVersionId: 'apv_none',
    });
    expect(repo.reads).toEqual([]);
  });

  it('refuses a key case variant before reading anything (S03-DR-037)', async () => {
    const { resolver, withReadTx, events } = setup(policyOf([financeApprovers([{ user: F }])]));
    for (const key of ['Finance-Approvers', 'FINANCE-APPROVERS', 'finance approvers']) {
      const error: unknown = await resolver
        .resolveRoleMapping(CTX, key, AT)
        .catch((e: unknown) => e);
      expect(error).toBeInstanceOf(KernelError);
      expect(error).toMatchObject({ code: 'VALIDATION_FAILED' });
    }
    expect(withReadTx).not.toHaveBeenCalled();
    expect(events).toEqual([]);
  });

  it('is EMPTY when no member is valid at `at`', async () => {
    const { resolver } = setup(
      policyOf([
        financeApprovers([
          { user: F, validUntil: AT },
          { group: G, validFrom: LATER },
        ]),
      ]),
    );
    expect(await resolver.resolveRoleMapping(CTX, 'finance-approvers', AT)).toMatchObject({
      status: 'EMPTY',
      users: [],
      groups: [],
    });
  });

  it('reports a user active only while the directory has an active Atlassian account', async () => {
    repo.records.set('acc-inactive', {
      accountType: 'atlassian',
      status: 'INACTIVE',
      displayName: null,
    });
    repo.records.set('acc-customer', {
      accountType: 'customer',
      status: 'ACTIVE',
      displayName: null,
    });
    repo.records.set('acc-active', {
      accountType: 'atlassian',
      status: 'ACTIVE',
      displayName: null,
    });
    const { resolver } = setup(
      policyOf([
        financeApprovers(
          ['acc-inactive', 'acc-customer', 'acc-active', 'acc-unseen'].map((user) => ({ user })),
        ),
      ]),
    );
    const { users } = await resolver.resolveRoleMapping(CTX, 'finance-approvers', AT);
    expect(users.map((u) => [u.accountId, u.active])).toEqual([
      ['acc-inactive', false],
      ['acc-customer', false],
      ['acc-active', true],
      ['acc-unseen', true],
    ]);
  });

  it('merges duplicate member rows, keeping any decision grant', async () => {
    const { resolver } = setup(
      policyOf([
        financeApprovers([{ user: F }, { user: F, grant: true }, { group: G }, { group: G }]),
      ]),
    );
    const resolved = await resolver.resolveRoleMapping(CTX, 'finance-approvers', AT);
    expect(resolved.users).toEqual([
      { accountId: F, via: 'DIRECT', memberDecisionGrant: true, active: true },
    ]);
    expect(resolved.groups).toHaveLength(1);
  });

  it('reads in the given transaction, else in read-only ones of its own', async () => {
    const { resolver, withReadTx } = setup(policyOf([financeApprovers([{ user: F }])]));
    await resolver.resolveRoleMapping(CTX, 'finance-approvers', AT, { tx: TX });
    expect(withReadTx).not.toHaveBeenCalled();
    await resolver.resolveRoleMapping(CTX, 'finance-approvers', AT);
    expect(withReadTx).toHaveBeenCalledTimes(2);
  });
});

describe('group expansion (≤ 20 groups, ≤ 200 members, S03-DR-038)', () => {
  it('lists members through a group, direct membership first, truncation flagged', async () => {
    const groups = scriptedGroups({ [G]: listed([F, 'acc-m1', 'acc-m2'], true) });
    const { resolver, events } = setup(
      policyOf([financeApprovers([{ user: F }, { group: G, grant: true }])]),
      groups.source,
    );
    const resolved = await resolver.resolveRoleMapping(CTX, 'finance-approvers', AT, {
      expandGroups: true,
    });
    expect(resolved.status).toBe('RESOLVED');
    expect(resolved.users).toEqual([
      { accountId: F, via: 'DIRECT', memberDecisionGrant: false, active: true },
      { accountId: 'acc-m1', via: 'GROUP', groupId: G, memberDecisionGrant: true, active: true },
      { accountId: 'acc-m2', via: 'GROUP', groupId: G, memberDecisionGrant: true, active: true },
    ]);
    expect(resolved.groups).toEqual([
      { groupId: G, memberDecisionGrant: true, expanded: true, truncated: true },
    ]);
    expect(repo.reads).toEqual([[F, 'acc-m1', 'acc-m2']]);
    expect(events).toEqual([{ status: 'RESOLVED', expanded: true }]);
  });

  it('lists a user in several groups through one with a decision grant', async () => {
    const groups = scriptedGroups({
      'grp-plain': listed(['acc-m1']),
      'grp-granted': listed(['acc-m1']),
    });
    const { resolver } = setup(
      policyOf([financeApprovers([{ group: 'grp-plain' }, { group: 'grp-granted', grant: true }])]),
      groups.source,
    );
    const { users } = await resolver.resolveRoleMapping(CTX, 'finance-approvers', AT, {
      expandGroups: true,
    });
    expect(users).toEqual([
      {
        accountId: 'acc-m1',
        via: 'GROUP',
        groupId: 'grp-granted',
        memberDecisionGrant: true,
        active: true,
      },
    ]);
  });

  it('marks members the gateway or the directory reports inactive', async () => {
    repo.records.set('acc-left', {
      accountType: 'atlassian',
      status: 'INACTIVE',
      displayName: null,
    });
    const groups = scriptedGroups({
      [G]: {
        members: [
          { accountId: 'acc-off', accountType: 'atlassian', active: false },
          { accountId: 'acc-app', accountType: 'app', active: true },
          { accountId: 'acc-left', accountType: 'atlassian', active: true },
        ],
        truncated: false,
      },
    });
    const { resolver } = setup(policyOf([financeApprovers([{ group: G }])]), groups.source);
    const { users } = await resolver.resolveRoleMapping(CTX, 'finance-approvers', AT, {
      expandGroups: true,
    });
    expect(users.map((u) => u.active)).toEqual([false, false, false]);
  });

  it('is PARTIAL when a group cannot be expanded; the others still are', async () => {
    const groups = scriptedGroups({ [G]: listed(['acc-m1']) });
    const { resolver, events } = setup(
      policyOf([financeApprovers([{ group: G }, { group: 'grp-down' }])]),
      groups.source,
    );
    const resolved = await resolver.resolveRoleMapping(CTX, 'finance-approvers', AT, {
      expandGroups: true,
    });
    expect(resolved.status).toBe('PARTIAL');
    expect(resolved.users.map((u) => u.accountId)).toEqual(['acc-m1']);
    expect(resolved.groups.map((g) => [g.groupId, g.expanded])).toEqual([
      [G, true],
      ['grp-down', false],
    ]);
    expect(events).toEqual([{ status: 'PARTIAL', expanded: true }]);
  });

  it('expands at most 20 groups, 4 at a time; the rest make it PARTIAL', async () => {
    const ids = Array.from({ length: MAX_EXPANDED_GROUPS + 2 }, (_, i) => `grp-${String(i)}`);
    const groups = scriptedGroups(Object.fromEntries(ids.map((id) => [id, listed([])])));
    const { resolver } = setup(
      policyOf([financeApprovers(ids.map((group) => ({ group })))]),
      groups.source,
    );
    const resolved = await resolver.resolveRoleMapping(CTX, 'finance-approvers', AT, {
      expandGroups: true,
    });
    expect(resolved.status).toBe('PARTIAL');
    expect(groups.calls).toEqual(ids.slice(0, MAX_EXPANDED_GROUPS));
    expect(groups.maxInFlight()).toBe(4);
    expect(resolved.groups.filter((g) => !g.expanded).map((g) => g.groupId)).toEqual(
      ids.slice(MAX_EXPANDED_GROUPS),
    );
  });

  it('is PARTIAL without a group source', async () => {
    const { resolver } = setup(policyOf([financeApprovers([{ user: F }, { group: G }])]));
    expect(
      await resolver.resolveRoleMapping(CTX, 'finance-approvers', AT, { expandGroups: true }),
    ).toMatchObject({ status: 'PARTIAL' });
    const direct = setup(policyOf([financeApprovers([{ user: F }])]));
    expect(
      await direct.resolver.resolveRoleMapping(CTX, 'finance-approvers', AT, {
        expandGroups: true,
      }),
    ).toMatchObject({ status: 'RESOLVED' });
  });
});

describe('previewRoleMapping display names', () => {
  it('prefers the caller-readable name, then the directory, then the member row', async () => {
    repo.records.set(F, { accountType: 'atlassian', status: 'ACTIVE', displayName: 'Fiona (dir)' });
    repo.records.set('acc-m1', {
      accountType: 'atlassian',
      status: 'ACTIVE',
      displayName: 'M1 (dir)',
    });
    repo.names.set('USER:acc-direct', 'Direct (row)');
    repo.names.set(`GROUP:${G}`, 'Finance');
    const groups = scriptedGroups({
      [G]: {
        members: [
          { accountId: 'acc-m1', accountType: 'atlassian', active: true, displayName: 'M1 (live)' },
          { accountId: 'acc-m2', accountType: 'atlassian', active: true },
        ],
        truncated: false,
      },
    });
    const { resolver } = setup(
      policyOf([financeApprovers([{ user: F }, { user: 'acc-direct' }, { group: G }])]),
      groups.source,
    );
    const preview = await resolver.previewRoleMapping(CTX, 'finance-approvers', AT, {
      expandGroups: true,
    });
    expect(preview.users.map((u) => [u.accountId, u.displayName])).toEqual([
      [F, 'Fiona (dir)'],
      ['acc-direct', 'Direct (row)'],
      ['acc-m1', 'M1 (live)'],
      ['acc-m2', undefined],
    ]);
    expect(preview.groups[0]?.displayName).toBe('Finance');

    const resolved = await resolver.resolveRoleMapping(CTX, 'finance-approvers', AT, {
      expandGroups: true,
    });
    expect(resolved.users.every((u) => !('displayName' in u))).toBe(true);
    expect(resolved.groups.every((g) => !('displayName' in g))).toBe(true);
  });
});
