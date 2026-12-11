import {
  DEFAULT_PUBLICATION_POLICY,
  GetMyCapabilitiesResult,
  MAX_CAPABILITY_RESOURCES,
  permissionMeta,
} from '@procedureos/contracts';
import type {
  AuthzFacts,
  CapabilityMap,
  Instant,
  PermissionKey,
  PolicySnapshotMember,
  ResourceRef,
  Tx,
} from '@procedureos/contracts';
import { FixedClock, TEST_TENANT_ID, trustedContext } from '@procedureos/kernel/testing';
import { describe, expect, it } from 'vitest';
import { compilePolicy } from '../domain/evaluator/compiled-policy.js';
import { evaluate } from '../domain/evaluator/evaluate.js';
import type { GroupMembershipView } from '../domain/evaluator/evaluate.js';
import { buildPolicySnapshot } from '../domain/policy-snapshot.js';
import { TEMPLATE_ROLE_SEEDS } from '../domain/seed-defaults.js';
import { sodEngine } from '../domain/sod/rules/index.js';
import { ACTIONS_BY_RESOURCE_KIND, CapabilitiesService } from './capabilities.js';
import type { CapabilitiesEvent, CapabilitiesOptions } from './capabilities.js';
import { FactsLoaderRegistry } from './facts-registry.js';
import { GroupsUnavailableError } from './identity-directory.js';

const TX = Object.freeze({}) as Tx;
const clock = new FixedClock('2026-12-11T10:00:00.000Z');
const NOW = clock.now();
const EARLIER = '2026-12-01T00:00:00.000Z' as Instant;
const APPROVER = 'acc-approver';
const PARTICIPANT = 'acc-participant';
const REQUESTER = 'acc-requester';

const member = (
  id: PolicySnapshotMember['id'],
  target: PolicySnapshotMember['target'],
  principal: PolicySnapshotMember['principal'],
  memberDecisionGrant = false,
): PolicySnapshotMember => ({
  id,
  target,
  principal,
  scope: { kind: 'TENANT' },
  validFrom: EARLIER,
  validUntil: null,
  memberDecisionGrant,
});

/** APPROVER and PARTICIPANT for `APPROVER`, PARTICIPANT for `PARTICIPANT`; `grp-finance` decides. */
const policy = compilePolicy(
  buildPolicySnapshot({
    tenantId: TEST_TENANT_ID,
    templateVersion: 1,
    roles: TEMPLATE_ROLE_SEEDS.map((seed) => ({
      id: `rol_${seed.key}`,
      key: seed.key,
      kind: 'TEMPLATE',
      status: 'ACTIVE',
      permissions: seed.permissions,
    })),
    members: [
      member('rmb_0001', { kind: 'ROLE', id: 'rol_APPROVER' }, { type: 'USER', id: APPROVER }),
      member('rmb_0002', { kind: 'ROLE', id: 'rol_PARTICIPANT' }, { type: 'USER', id: APPROVER }),
      member(
        'rmb_0003',
        { kind: 'ROLE', id: 'rol_PARTICIPANT' },
        { type: 'USER', id: PARTICIPANT },
      ),
      member(
        'rmb_0009',
        { kind: 'ROLE_MAPPING', id: 'rmp_finance' },
        { type: 'GROUP', id: 'grp-finance' },
        true,
      ),
    ],
    roleMappings: [
      {
        id: 'rmp_finance',
        key: 'finance-approvers',
        purpose: 'APPROVAL',
        requiredPermissions: [],
        status: 'ACTIVE',
      },
    ],
    sodPolicies: [],
    delegations: [],
    appContextGrants: [],
    publicationPolicy: DEFAULT_PUBLICATION_POLICY,
  }),
  { id: 'apv_0007', no: 7 },
);

const GROUPS: Readonly<Record<string, GroupMembershipView>> = {
  [APPROVER]: {
    groupIds: new Set(['grp-finance']),
    syncedAt: '2026-12-11T09:59:30.000Z' as Instant,
  },
  [PARTICIPANT]: { groupIds: new Set(), syncedAt: '2026-12-11T09:59:30.000Z' as Instant },
};

type ApprovalOptions = { readonly participants?: readonly string[]; readonly requester?: string };

const approvalFacts = (options: ApprovalOptions = {}): AuthzFacts => ({
  kind: 'APPROVAL',
  stepId: 'stp_1',
  nodeId: 'financeApproval',
  approvalRoleBinding: 'role-mapping:finance-approvers',
  requiredApprovals: 1,
  existingApprovals: [],
  coveredPerformerAccountIds: [],
  approversOfRelatedNodes: {},
  execution: {
    runId: 'run_1',
    procedureId: 'prc_1',
    versionId: 'pv_1',
    requesterAccountId: options.requester ?? REQUESTER,
    initiatorAccountId: options.requester ?? REQUESTER,
    ownerAccountIds: [],
    participantAccountIds: options.participants ?? [APPROVER, PARTICIPANT],
    procedureOwnerAccountIds: [],
    policies: { requesterSelfApproval: 'forbidden' },
  },
  loadedAt: NOW,
  loadedBy: 'execution',
});

const approval = (id: string): ResourceRef => ({ kind: 'APPROVAL', id });

type Harness = {
  readonly service: CapabilitiesService;
  readonly calls: {
    policies: number;
    lookups: number;
    groups: boolean[];
    loads: (readonly ResourceRef[])[];
    readTx: number;
  };
  readonly events: CapabilitiesEvent[];
};

type HarnessOptions = {
  /** Facts by approval id; an id without facts does not exist. */
  readonly facts?: Readonly<Record<string, AuthzFacts>>;
  /** Controlled group checks cannot be confirmed fresh. */
  readonly groupsUnavailable?: boolean;
  /** The policy cannot be read. */
  readonly policyUnavailable?: boolean;
};

function harness(options: HarnessOptions = {}): Harness {
  const calls: Harness['calls'] = { policies: 0, lookups: 0, groups: [], loads: [], readTx: 0 };
  const events: CapabilitiesEvent[] = [];
  const facts = options.facts ?? { apr_1: approvalFacts() };
  const registry = new FactsLoaderRegistry({ clock }).registerFactsLoader({
    module: 'execution',
    kinds: ['APPROVAL'],
    load: (_tx, _ctx, refs) => {
      calls.loads.push(refs);
      const found = refs.flatMap((ref): [string, AuthzFacts][] => {
        const f = facts[ref.id];
        return f === undefined ? [] : [[ref.id, f]];
      });
      return Promise.resolve(new Map(found));
    },
  });
  const deps: CapabilitiesOptions = {
    clock,
    db: {
      withReadTx: (_ctx, fn) => {
        calls.readTx += 1;
        return fn(TX);
      },
    },
    policies: {
      locked: () => Promise.reject(new Error('capabilities read the cached policy')),
      cached: () => {
        calls.policies += 1;
        if (options.policyUnavailable === true) return Promise.reject(new Error('database down'));
        return Promise.resolve({ status: 'ACTIVE', policy });
      },
    },
    directory: {
      lookup: (_tx, _tenantId, accountId) => {
        calls.lookups += 1;
        return Promise.resolve({
          standing: { status: 'ACTIVE', accountType: 'atlassian' },
          groups: GROUPS[accountId] ?? null,
        });
      },
      groupsFor: (_tx, _tenantId, accountId, _cached, controlled) => {
        calls.groups.push(controlled);
        if (controlled && options.groupsUnavailable === true) {
          return Promise.reject(new GroupsUnavailableError());
        }
        const view = GROUPS[accountId] ?? { groupIds: new Set<string>(), syncedAt: NOW };
        return Promise.resolve({ view, refreshed: false });
      },
    },
    sod: sodEngine,
    facts: registry.seal(),
    onCapabilities: (event) => events.push(event),
  };
  return { service: new CapabilitiesService(deps), calls, events };
}

const ctxOf = (accountId: string) => trustedContext({ principal: { type: 'USER', accountId } });

function actionsOf(map: CapabilityMap, id: string) {
  return map.resources.find((resource) => resource.ref.id === id)?.actions;
}

describe('CapabilitiesService.getMyCapabilities', () => {
  it('evaluates every action of a visible resource', async () => {
    const { service } = harness();
    const map = await service.getMyCapabilities(ctxOf(APPROVER), [approval('apr_1')]);

    expect(map).toMatchObject({
      policyVersionId: 'apv_0007',
      evaluatedAt: NOW,
      principal: `user:${APPROVER}`,
      tenant: {},
      omittedCount: 0,
    });
    expect(map.resources).toEqual([
      {
        ref: approval('apr_1'),
        actions: {
          'execution.read': { state: 'ALLOWED' },
          'approval.decide': { state: 'ALLOWED' },
        },
      },
    ]);
  });

  it('answers a denied action with its static reason and whom to contact', async () => {
    const { service } = harness();
    const map = await service.getMyCapabilities(ctxOf(PARTICIPANT), [approval('apr_1')]);

    expect(actionsOf(map, 'apr_1')).toEqual({
      'execution.read': { state: 'ALLOWED' },
      'approval.decide': {
        state: 'DENIED',
        reasonKey: 'pos.authz.noGrant',
        remediationRoleKey: 'finance-approvers',
      },
    });
  });

  it('marks a separation-of-duties conflict SOD_BLOCKED', async () => {
    const { service } = harness({ facts: { apr_1: approvalFacts({ requester: APPROVER }) } });
    const map = await service.getMyCapabilities(ctxOf(APPROVER), [approval('apr_1')]);

    expect(actionsOf(map, 'apr_1')?.['approval.decide']).toEqual({
      state: 'SOD_BLOCKED',
      reasonKey: 'pos.authz.sodRequesterSelfApproval',
      remediationRoleKey: 'finance-approvers',
    });
  });

  it('marks a controlled action INDETERMINATE when the groups cannot be confirmed fresh', async () => {
    const { service } = harness({ groupsUnavailable: true });
    const map = await service.getMyCapabilities(ctxOf(APPROVER), [approval('apr_1')]);

    expect(actionsOf(map, 'apr_1')).toEqual({
      'execution.read': { state: 'ALLOWED' },
      'approval.decide': { state: 'INDETERMINATE' },
    });
  });

  it('omits missing and invisible resources alike, only counting them', async () => {
    const { service } = harness({
      facts: {
        apr_1: approvalFacts(),
        apr_2: approvalFacts({ participants: [APPROVER] }),
      },
    });
    const map = await service.getMyCapabilities(ctxOf(PARTICIPANT), [
      approval('apr_1'),
      approval('apr_2'),
      approval('apr_missing'),
      { kind: 'PROCEDURE', id: 'prc_without_loader' },
      { kind: 'TENANT', id: 'tnt_01JF0000000000000000000002' },
    ]);

    expect(map.resources.map((resource) => resource.ref.id)).toEqual(['apr_1']);
    expect(map.omittedCount).toBe(4);
    expect(JSON.stringify(map)).not.toMatch(/apr_2|apr_missing|prc_without_loader|0002/);
  });

  it('loads the facts of each kind in one batch and the policy and account once', async () => {
    const facts = Object.fromEntries(
      Array.from({ length: 50 }, (_, i) => [`apr_${String(i)}`, approvalFacts()]),
    );
    const { service, calls } = harness({ facts });
    const refs = Object.keys(facts).map(approval);
    const map = await service.getMyCapabilities(ctxOf(APPROVER), [...refs, ...refs]);

    expect(map.resources).toHaveLength(50);
    expect(map.omittedCount).toBe(0);
    expect(calls).toMatchObject({ policies: 1, lookups: 1, readTx: 1 });
    expect(calls.loads).toEqual([refs]);
    expect(calls.groups).toEqual([true]);
  });

  it(`evaluates at most ${String(MAX_CAPABILITY_RESOURCES)} distinct resources`, async () => {
    const facts = Object.fromEntries(
      Array.from({ length: 105 }, (_, i) => [`apr_${String(i)}`, approvalFacts()]),
    );
    const { service, calls } = harness({ facts });
    const map = await service.getMyCapabilities(ctxOf(APPROVER), Object.keys(facts).map(approval));

    expect(calls.loads[0]).toHaveLength(MAX_CAPABILITY_RESOURCES);
    expect(map.resources).toHaveLength(MAX_CAPABILITY_RESOURCES);
    expect(map.omittedCount).toBe(5);
  });

  it('adds the tenant-level permissions for navigation on request', async () => {
    const { service } = harness();
    const map = await service.getMyCapabilities(ctxOf(APPROVER), [], { includeTenant: true });

    expect(Object.keys(map.tenant).sort()).toEqual(
      [...(ACTIONS_BY_RESOURCE_KIND.get('TENANT') ?? [])].sort(),
    );
    expect(map.tenant['roles.manage']).toBe('DENIED');
    expect(new Set(Object.values(map.tenant))).toEqual(new Set(['ALLOWED', 'DENIED']));
    expect(map.resources).toEqual([]);
  });

  it('agrees with the evaluator on every action', async () => {
    const cases = [
      [APPROVER, approvalFacts()],
      [APPROVER, approvalFacts({ requester: APPROVER })],
      [PARTICIPANT, approvalFacts()],
    ] as const;
    for (const [accountId, facts] of cases) {
      const { service } = harness({ facts: { apr_1: facts } });
      const actions = actionsOf(
        await service.getMyCapabilities(ctxOf(accountId), [approval('apr_1')]),
        'apr_1',
      );
      for (const permission of ACTIONS_BY_RESOURCE_KIND.get('APPROVAL') ?? []) {
        expect({ permission, allowed: actions?.[permission]?.state === 'ALLOWED' }).toEqual({
          permission,
          allowed: decide(accountId, permission, facts),
        });
      }
    }
  });

  it('uses the caller transaction when given one', async () => {
    const { service, calls } = harness();
    await service.getMyCapabilities(ctxOf(APPROVER), [approval('apr_1')], { tx: TX });
    expect(calls.readTx).toBe(0);
  });

  it('reports each call, failed ones too', async () => {
    const { service, events } = harness();
    await service.getMyCapabilities(ctxOf(APPROVER), [approval('apr_1'), approval('apr_2')]);
    const failing = harness({ policyUnavailable: true });
    await expect(
      failing.service.getMyCapabilities(ctxOf(APPROVER), [approval('apr_1')]),
    ).rejects.toThrow('database down');
    events.push(...failing.events);
    expect(events.map((event) => event.resourceCount)).toEqual([2, 1]);
    expect(events.every((event) => event.durationMs >= 0)).toBe(true);
  });

  it('answers the query result contract', async () => {
    const { service } = harness();
    const map = await service.getMyCapabilities(ctxOf(PARTICIPANT), [approval('apr_1')], {
      includeTenant: true,
    });
    expect(
      GetMyCapabilitiesResult.safeParse({ ...map, resources: [...map.resources] }).success,
    ).toBe(true);
  });
});

function decide(accountId: string, permission: PermissionKey, facts: AuthzFacts): boolean {
  const result = evaluate({
    tenantId: TEST_TENANT_ID,
    tenantStatus: 'ACTIVE',
    policy,
    principal: { type: 'USER', accountId },
    standing: { status: 'ACTIVE', accountType: 'atlassian' },
    groups: GROUPS[accountId] ?? { groupIds: new Set(), syncedAt: NOW },
    permission,
    controlled: permissionMeta(permission).controlled,
    resource: approval('apr_1'),
    facts,
    sod: sodEngine,
    now: NOW,
  });
  if (result.kind !== 'DECIDED') throw new Error('expected a decision');
  return result.decision.allowed;
}
