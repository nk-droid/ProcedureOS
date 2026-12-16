import {
  DEFAULT_PUBLICATION_POLICY,
  GetMyCapabilitiesResult,
  MAX_CAPABILITY_RESOURCES,
  PERMISSION_KEYS,
  permissionMeta,
} from '@procedureos/contracts';
import type {
  AuthzFacts,
  CapabilityMap,
  Instant,
  PermissionKey,
  PolicySnapshotMember,
  ResourceRef,
  RoleTemplateKey,
  TenantCapabilityState,
  Tx,
} from '@procedureos/contracts';
import { FixedClock, TEST_TENANT_ID, trustedContext } from '@procedureos/kernel/testing';
import { describe, expect, it } from 'vitest';
import { compilePolicy } from '../domain/evaluator/compiled-policy.js';
import type { CompiledPolicy } from '../domain/evaluator/compiled-policy.js';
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
  scope: PolicySnapshotMember['scope'] = { kind: 'TENANT' },
): PolicySnapshotMember => ({
  id,
  target,
  principal,
  scope,
  validFrom: EARLIER,
  validUntil: null,
  memberDecisionGrant,
});

/** The template roles with these members, and the `finance-approvers` mapping. */
const compile = (members: readonly PolicySnapshotMember[]): CompiledPolicy =>
  compilePolicy(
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
      members: [...members],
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

/** APPROVER and PARTICIPANT for `APPROVER`, PARTICIPANT for `PARTICIPANT`; `grp-finance` decides. */
const policy = compile([
  member('rmb_0001', { kind: 'ROLE', id: 'rol_APPROVER' }, { type: 'USER', id: APPROVER }),
  member('rmb_0002', { kind: 'ROLE', id: 'rol_PARTICIPANT' }, { type: 'USER', id: APPROVER }),
  member('rmb_0003', { kind: 'ROLE', id: 'rol_PARTICIPANT' }, { type: 'USER', id: PARTICIPANT }),
  member(
    'rmb_0009',
    { kind: 'ROLE_MAPPING', id: 'rmp_finance' },
    { type: 'GROUP', id: 'grp-finance' },
    true,
  ),
]);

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
  /** Another policy than the approver one. */
  readonly policy?: CompiledPolicy;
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
        return Promise.resolve({ status: 'ACTIVE', policy: options.policy ?? policy });
      },
    },
    directory: {
      lookup: (_tx, _ctx, accountId) => {
        calls.lookups += 1;
        return Promise.resolve({
          standing: { status: 'ACTIVE', accountType: 'atlassian' },
          groups: GROUPS[accountId] ?? null,
        });
      },
      groupsFor: (_ctx, accountId, _cached, controlled) => {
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

  it('adds every catalog permission before any resource is named, on request', async () => {
    const { service } = harness();
    const map = await service.getMyCapabilities(ctxOf(APPROVER), [], { includeTenant: true });

    expect(Object.keys(map.tenant)).toEqual([...PERMISSION_KEYS]);
    expect(map.tenant).toMatchObject({
      'roles.manage': 'DENIED',
      'agent.use': 'ALLOWED',
      'approval.decide': 'ALLOWED',
      'execution.read': 'CONDITIONAL',
    });
    expect(new Set(Object.values(map.tenant))).toEqual(
      new Set(['ALLOWED', 'CONDITIONAL', 'DENIED']),
    );
    expect(map.resources).toEqual([]);
    expect((await service.getMyCapabilities(ctxOf(APPROVER), [approval('apr_1')])).tenant).toEqual(
      {},
    );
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

describe('tenant-level capabilities (S03 design §5.7, S17-DR-018)', () => {
  const USER = 'acc-user';
  let next = 100;
  const role = (key: RoleTemplateKey, scope?: PolicySnapshotMember['scope']) =>
    member(
      `rmb_${String((next += 1))}`,
      { kind: 'ROLE', id: `rol_${key}` },
      { type: 'USER', id: USER },
      false,
      scope,
    );
  const tenantOf = async (
    members: readonly PolicySnapshotMember[],
    options: HarnessOptions = {},
  ): Promise<CapabilityMap['tenant']> => {
    const { service } = harness({ ...options, policy: compile(members) });
    return (await service.getMyCapabilities(ctxOf(USER), [], { includeTenant: true })).tenant;
  };

  it('is ALLOWED through a tenant-wide grant', async () => {
    expect(await tenantOf([role('OPERATIONS_MANAGER')])).toMatchObject({
      'execution.read': 'ALLOWED',
      'execution.manage': 'ALLOWED',
      'deviation.raise': 'ALLOWED',
    });
  });

  it('is CONDITIONAL through a constrained or procedure-scoped grant only', async () => {
    expect(await tenantOf([role('PARTICIPANT')])).toMatchObject({
      'execution.read': 'CONDITIONAL',
      'evidence.submit': 'CONDITIONAL',
      'execution.start': 'ALLOWED',
    });
    const scoped = await tenantOf([role('PROCEDURE_AUTHOR', { kind: 'PROCEDURE', id: 'prc_1' })]);
    expect(scoped).toMatchObject({
      'procedure.read': 'CONDITIONAL',
      'procedure.author': 'CONDITIONAL',
      // On the tenant only: a procedure-scoped grant admits nothing.
      'procedure.create': 'DENIED',
      // On the tenant and on sources: refused on the tenant, admitted on some sources.
      'source.import': 'CONDITIONAL',
    });
    // An owner's audit read covers their own procedures and runs, not the tenant's audit.
    expect((await tenantOf([role('PROCEDURE_OWNER')]))['audit.read']).toBe('CONDITIONAL');
  });

  it('is DENIED without a grant', async () => {
    const tenant = await tenantOf([]);
    expect(Object.keys(tenant)).toEqual([...PERMISSION_KEYS]);
    expect(new Set(Object.values(tenant))).toEqual(new Set(['DENIED']));
  });

  it('gives ORG_ADMIN alone the administration and the library, and no run work', async () => {
    const tenant = await tenantOf([role('ORG_ADMIN')]);
    expect(tenant).toMatchObject({
      'tenant.admin': 'ALLOWED',
      'roles.manage': 'ALLOWED',
      'integrations.manage': 'ALLOWED',
      'procedure.read': 'ALLOWED',
      'execution.read': 'DENIED',
      'approval.decide': 'DENIED',
      'audit.read': 'DENIED',
    });
  });

  it('is INDETERMINATE when a controlled group grant cannot be confirmed fresh', async () => {
    const viaGroup = member(
      'rmb_0200',
      { kind: 'ROLE', id: 'rol_APPROVER' },
      { type: 'GROUP', id: 'grp-approvers' },
    );
    const tenant = await tenantOf([viaGroup], { groupsUnavailable: true });
    expect(tenant['approval.decide']).toBe('INDETERMINATE');
    expect(tenant['execution.read']).toBe('DENIED');
  });

  it('names no resource and does not depend on the resources asked for', async () => {
    const { service } = harness({
      facts: { apr_1: approvalFacts(), apr_2: approvalFacts({ participants: [APPROVER] }) },
    });
    const alone = await service.getMyCapabilities(ctxOf(PARTICIPANT), [], { includeTenant: true });
    const asked = await service.getMyCapabilities(
      ctxOf(PARTICIPANT),
      [approval('apr_1'), approval('apr_2')],
      { includeTenant: true },
    );
    expect(asked.tenant).toEqual(alone.tenant);
    expect(alone.tenant['execution.read']).toBe('CONDITIONAL');
    expect(JSON.stringify(alone)).not.toMatch(/apr_|prc_|run_/);
  });

  /** COMPACT_3 platform roles (docs/DEMO-FIXTURES.md, tools/seed procedureos plan). */
  const PERSONAS: Readonly<Record<string, readonly RoleTemplateKey[]>> = {
    U1: ['PROCEDURE_AUTHOR', 'PROCEDURE_OWNER', 'PARTICIPANT'],
    U2: ['PROCEDURE_REVIEWER', 'APPROVER'],
    U3: ['PUBLISHER_CONTROL_OWNER', 'APPROVER'],
    admin: ['ORG_ADMIN'],
  };
  const NAV_KEYS: readonly PermissionKey[] = [
    'procedure.read',
    'procedure.create',
    'procedure.review',
    'source.import',
    'execution.read',
    'execution.start',
    'approval.decide',
    'evidence.assess',
    'tenant.admin',
  ];

  it.each<[string, Partial<Record<PermissionKey, TenantCapabilityState>>]>([
    [
      'U1',
      {
        'procedure.read': 'ALLOWED',
        'procedure.create': 'ALLOWED',
        'procedure.review': 'DENIED',
        'source.import': 'ALLOWED',
        'execution.read': 'CONDITIONAL',
        'execution.start': 'ALLOWED',
        'approval.decide': 'DENIED',
        'evidence.assess': 'DENIED',
        'tenant.admin': 'DENIED',
      },
    ],
    [
      'U2',
      {
        'procedure.read': 'ALLOWED',
        'procedure.create': 'DENIED',
        'procedure.review': 'ALLOWED',
        'source.import': 'DENIED',
        'execution.read': 'CONDITIONAL',
        'execution.start': 'DENIED',
        'approval.decide': 'ALLOWED',
        'evidence.assess': 'ALLOWED',
        'tenant.admin': 'DENIED',
      },
    ],
    [
      'U3',
      {
        'procedure.read': 'ALLOWED',
        'procedure.create': 'DENIED',
        'procedure.review': 'ALLOWED',
        'source.import': 'DENIED',
        'execution.read': 'ALLOWED',
        'execution.start': 'DENIED',
        'approval.decide': 'ALLOWED',
        'evidence.assess': 'ALLOWED',
        'tenant.admin': 'DENIED',
      },
    ],
    [
      'admin',
      {
        'procedure.read': 'ALLOWED',
        'procedure.create': 'DENIED',
        'procedure.review': 'DENIED',
        'source.import': 'DENIED',
        'execution.read': 'DENIED',
        'execution.start': 'DENIED',
        'approval.decide': 'DENIED',
        'evidence.assess': 'DENIED',
        'tenant.admin': 'ALLOWED',
      },
    ],
  ])('answers the COMPACT_3 persona %s', async (persona, expected) => {
    const tenant = await tenantOf((PERSONAS[persona] ?? []).map((key) => role(key)));
    expect(Object.fromEntries(NAV_KEYS.map((key) => [key, tenant[key]]))).toEqual(expected);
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
