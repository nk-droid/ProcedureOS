import {
  ERROR_CATALOG,
  IAM_EVENTS,
  MESSAGES_EN,
  TENANCY_EVENTS,
  PERMISSION_KEYS,
  buildEventRegistry,
  permissionMeta,
} from '@procedureos/contracts';
import type {
  AuthzDecision,
  AuthzFacts,
  CapabilityMap,
  CapabilityState,
  PermissionKey,
  Principal,
  ResourceKind,
  ResourceRef,
  TenantId,
  TrustedContext,
  Tx,
} from '@procedureos/contracts';
import {
  CursorCodec,
  KernelOutboxWriter,
  QueryBus,
  QueryRegistry,
  Secret,
  StageRejection,
  UlidGenerator,
} from '@procedureos/kernel';
import {
  FIT_TEST,
  FakeFlagReader,
  FixedClock,
  createTestDatabase,
  trustedContext,
} from '@procedureos/kernel/testing';
import type { TestDatabase } from '@procedureos/kernel/testing';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { composeAuthorization } from '../../src/composition/iam.js';
import type { ComposedAuthorization } from '../../src/composition/iam.js';
import {
  ACTIONS_BY_RESOURCE_KIND,
  GroupsUnavailableError,
  getMyCapabilitiesQuery,
  shapeDenialFor,
} from '../../src/modules/iam/index.js';
import type { AuthzFactsLoader } from '../../src/modules/iam/index.js';
import { bumpPolicyVersion } from '../../src/modules/iam/app/policy-versioning.js';
import { TenancyTenantResolver } from '../../src/modules/tenancy/index.js';

/** T03-014: `getMyCapabilities` over the stored policy (S03 design §5.7, S03-DR-049). */
const ids = new UlidGenerator();
const outbox = new KernelOutboxWriter({
  ids,
  events: buildEventRegistry([...TENANCY_EVENTS, ...IAM_EVENTS]),
});
const ADMIN = 'user:557058:admin';
const PARTICIPANT = '557058:participant';
const APPROVER = '557058:approver';
const MANAGER = '557058:manager';
const OTHER = '557058:other';
const VALID_FROM = '2026-01-01T00:00:00.000Z';

let tdb: TestDatabase;
let clock: FixedClock;
let tenantId: TenantId;
let facts: Map<string, AuthzFacts>;
let loads: Partial<Record<ResourceKind, number[]>>;
let authorization: ComposedAuthorization;

const ctxOf = (accountId: string, principal?: Principal): TrustedContext =>
  trustedContext({
    tenantId,
    principal: principal ?? { type: 'USER', accountId },
    correlationId: ids.next('cor'),
  });

const inTenant = <T>(fn: (tx: Tx) => Promise<T>) =>
  tdb.db.withTenantTx(ctxOf(ADMIN.slice('user:'.length)), {}, fn);

async function provision(): Promise<TenantId> {
  const resolver = new TenancyTenantResolver({
    db: tdb.db,
    ids,
    outbox,
    clock,
    appId: FIT_TEST.appId,
    environment: 'development',
    dataRegion: 'aws:us-west-2',
  });
  const base = trustedContext();
  const context: Omit<TrustedContext, 'tenantId'> = {
    workspace: 'LIVE',
    installationId: FIT_TEST.installationId,
    cloudId: 'cloud-a',
    environment: base.environment,
    principal: base.principal,
    surface: base.surface,
    tokens: base.tokens,
    correlationId: ids.next('cor'),
    locale: base.locale,
    timezone: base.timezone,
    receivedAt: base.receivedAt,
  };
  const tenant = await resolver.resolve(
    {
      cloudId: 'cloud-a',
      environmentId: FIT_TEST.environmentId,
      installationId: FIT_TEST.installationId,
    },
    { context, appId: FIT_TEST.appId, moduleType: 'jira:globalPage' },
  );
  if (tenant === null) throw new Error('no tenant provisioned');
  return tenant;
}

/** An active account whose group memberships were synced `syncedAgoMs` ago. */
async function addUser(accountId: string, groups: string[] = [], syncedAgoMs = 0): Promise<void> {
  const memberships = JSON.stringify({
    groupIds: groups,
    syncedAt: new Date(Date.parse(clock.now()) - syncedAgoMs).toISOString(),
    truncated: false,
    source: 'GATEWAY',
  });
  await tdb.postgres.sql(
    `INSERT INTO public.tenant_users (tenant_id, account_id, account_type, status, group_memberships)
     VALUES ($1, $2, 'atlassian', 'ACTIVE', $3)
     ON CONFLICT (tenant_id, account_id) DO UPDATE SET group_memberships = EXCLUDED.group_memberships`,
    [tenantId, accountId, memberships],
  );
}

function bump(): Promise<unknown> {
  return inTenant((tx) =>
    bumpPolicyVersion(
      tx,
      { ids, outbox },
      {
        tenantId,
        cause: 'MEMBER_CHANGED',
        command: 'assignRole',
        correlationId: ids.next('cor'),
        createdBy: ADMIN,
        now: clock.now(),
      },
    ),
  );
}

type Member = { readonly user?: string; readonly group?: string };

/** Grants a template role; the policy version is bumped by {@link bump}. */
async function assign(role: string, member: Member): Promise<void> {
  await tdb.postgres.sql(
    `INSERT INTO public.role_members (id, tenant_id, role_id, principal_type, principal_id,
       valid_from, granted_by, granted_at)
     SELECT $1, $2, r.id, $3, $4, $5, $6, now()
       FROM public.roles r WHERE r.tenant_id = $2 AND r.key = $7`,
    [
      ids.next('rmb'),
      tenantId,
      member.group === undefined ? 'USER' : 'GROUP',
      member.group ?? member.user,
      VALID_FROM,
      ADMIN,
      role,
    ],
  );
}

/** The `finance-approvers` role mapping with one member. */
async function mapApprovers(member: Member): Promise<void> {
  const mapping = ids.next('rmp');
  await tdb.postgres.sql(
    `INSERT INTO public.role_mappings (id, tenant_id, key, name, required_permissions, created_by)
     VALUES ($1, $2, 'finance-approvers', 'Finance approvers', $3, $4)`,
    [mapping, tenantId, ['approval.decide'], ADMIN],
  );
  await tdb.postgres.sql(
    `INSERT INTO public.role_members (id, tenant_id, role_mapping_id, principal_type, principal_id,
       member_decision_grant, valid_from, granted_by, granted_at)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, now())`,
    [
      ids.next('rmb'),
      tenantId,
      mapping,
      member.group === undefined ? 'USER' : 'GROUP',
      member.group ?? member.user,
      member.group !== undefined,
      VALID_FROM,
      ADMIN,
    ],
  );
}

type ApprovalOptions = { readonly participants: readonly string[]; readonly requester?: string };

/** Approval facts as the S11 loader will build them; stored for the test loader. */
function approval(options: ApprovalOptions): ResourceRef {
  const ref: ResourceRef = { kind: 'APPROVAL', id: ids.next('apr') };
  const requester = options.requester ?? OTHER;
  facts.set(ref.id, {
    kind: 'APPROVAL',
    stepId: ids.next('stp'),
    nodeId: 'financeApproval',
    approvalRoleBinding: 'role-mapping:finance-approvers',
    requiredApprovals: 1,
    existingApprovals: [],
    coveredPerformerAccountIds: [],
    approversOfRelatedNodes: {},
    execution: {
      runId: ids.next('run'),
      procedureId: ids.next('prc'),
      versionId: ids.next('prv'),
      requesterAccountId: requester,
      initiatorAccountId: requester,
      ownerAccountIds: [],
      participantAccountIds: options.participants,
      procedureOwnerAccountIds: [],
      policies: { requesterSelfApproval: 'forbidden' },
    },
    loadedAt: clock.now(),
    loadedBy: 'execution',
  });
  return ref;
}

/** A loader over the stored facts that counts the refs of each call. */
function testLoader(module: string, kinds: readonly ResourceKind[]): AuthzFactsLoader {
  return {
    module,
    kinds,
    load: (_tx, _ctx, refs) => {
      for (const kind of new Set(refs.map((ref) => ref.kind))) {
        (loads[kind] ??= []).push(refs.length);
      }
      const found = refs.flatMap((ref): [string, AuthzFacts][] => {
        const f = facts.get(ref.id);
        return f === undefined ? [] : [[ref.id, f]];
      });
      return Promise.resolve(new Map(found));
    },
  };
}

const capabilitiesOf = (accountId: string, refs: readonly ResourceRef[], includeTenant = false) =>
  authorization.capabilities.getMyCapabilities(ctxOf(accountId), refs, { includeTenant });

const actionsOf = (map: CapabilityMap, ref: ResourceRef) =>
  map.resources.find((resource) => resource.ref.id === ref.id)?.actions;

function stateOf(decision: AuthzDecision): CapabilityState {
  if (decision.allowed) return 'ALLOWED';
  return decision.code === 'SOD_VIOLATION' ? 'SOD_BLOCKED' : 'DENIED';
}

/** What `authorize` answers in a command transaction, as a capability state. */
async function authorizedState(
  ctx: TrustedContext,
  permission: PermissionKey,
  ref: ResourceRef,
  resourceFacts: AuthzFacts | undefined,
): Promise<CapabilityState> {
  try {
    const decision = await inTenant((tx) =>
      authorization.authz.authorize(ctx, permission, ref, resourceFacts, {
        tx,
        controlled: permissionMeta(permission).controlled,
      }),
    );
    return stateOf(decision);
  } catch (error) {
    if (error instanceof GroupsUnavailableError) return 'INDETERMINATE';
    throw error;
  }
}

beforeAll(async () => {
  tdb = await createTestDatabase();
});

afterAll(async () => {
  await tdb.stop();
});

beforeEach(async () => {
  await tdb.reset();
  clock = new FixedClock('2026-12-11T09:00:00.000Z');
  tenantId = await provision();
  facts = new Map();
  loads = {};
  authorization = composeAuthorization({
    db: tdb.db,
    clock,
    factsLoaders: [
      testLoader('execution', ['EXECUTION', 'APPROVAL']),
      testLoader('procedure', ['PROCEDURE']),
    ],
  });
  for (const account of [PARTICIPANT, APPROVER, MANAGER, OTHER]) await addUser(account);
  await assign('PARTICIPANT', { user: PARTICIPANT });
  await assign('APPROVER', { user: APPROVER });
  await assign('OPERATIONS_MANAGER', { user: MANAGER });
  await assign('ORG_ADMIN', { user: MANAGER });
  await mapApprovers({ user: APPROVER });
  await bump();
});

describe('getMyCapabilities (T03-014)', () => {
  it('omits invisible, missing and unloadable resources alike (S03-DR-049)', async () => {
    const mine = approval({ participants: [PARTICIPANT] });
    const theirs = approval({ participants: [OTHER] });
    const missing: ResourceRef = { kind: 'APPROVAL', id: ids.next('apr') };
    const unloadable: ResourceRef = { kind: 'DEVIATION', id: ids.next('dev') };
    const map = await capabilitiesOf(PARTICIPANT, [mine, theirs, missing, unloadable, mine]);

    expect(map.resources).toEqual([
      {
        ref: mine,
        actions: {
          'execution.read': { state: 'ALLOWED' },
          'approval.decide': {
            state: 'DENIED',
            reasonKey: 'pos.authz.noGrant',
            remediationRoleKey: 'finance-approvers',
          },
        },
      },
    ]);
    expect(map.omittedCount).toBe(3);
    expect(map.principal).toBe(`user:${PARTICIPANT}`);
    for (const hidden of [theirs, missing, unloadable]) {
      expect(JSON.stringify(map)).not.toContain(hidden.id);
    }
  });

  it('answers what authorize answers, for every action (S03-AC-024)', async () => {
    const refs = [
      approval({ participants: [PARTICIPANT, APPROVER] }),
      approval({ participants: [APPROVER], requester: APPROVER }),
      approval({ participants: [OTHER] }),
    ];
    for (const accountId of [PARTICIPANT, APPROVER, MANAGER, OTHER]) {
      const ctx = ctxOf(accountId);
      const map = await capabilitiesOf(accountId, refs);
      for (const ref of refs) {
        const read = await authorizedState(ctx, 'execution.read', ref, facts.get(ref.id));
        const actions = actionsOf(map, ref);
        expect({ accountId, ref: ref.id, visible: actions !== undefined }).toEqual({
          accountId,
          ref: ref.id,
          visible: read === 'ALLOWED',
        });
        for (const permission of ACTIONS_BY_RESOURCE_KIND.get('APPROVAL') ?? []) {
          if (actions === undefined) continue;
          expect({ accountId, permission, state: actions[permission]?.state }).toEqual({
            accountId,
            permission,
            state: await authorizedState(ctx, permission, ref, facts.get(ref.id)),
          });
        }
      }
    }
  });

  it('shows the approver allowed, and blocked by SoD on their own request', async () => {
    const open = approval({ participants: [APPROVER] });
    const own = approval({ participants: [APPROVER], requester: APPROVER });
    const map = await capabilitiesOf(APPROVER, [open, own]);
    expect(actionsOf(map, open)?.['approval.decide']).toEqual({ state: 'ALLOWED' });
    expect(actionsOf(map, own)?.['approval.decide']).toEqual({
      state: 'SOD_BLOCKED',
      reasonKey: 'pos.authz.sodRequesterSelfApproval',
      remediationRoleKey: 'finance-approvers',
    });
  });

  it('adds every permission before any resource is named, for navigation (S17-DR-018)', async () => {
    const tenantFacts: AuthzFacts = { kind: 'TENANT', loadedAt: clock.now(), loadedBy: 'iam' };
    const tenantRef: ResourceRef = { kind: 'TENANT', id: tenantId };
    for (const accountId of [MANAGER, PARTICIPANT, APPROVER]) {
      const map = await capabilitiesOf(accountId, [], true);
      expect(Object.keys(map.tenant)).toEqual([...PERMISSION_KEYS]);
      // A permission on the tenant alone is decided there, as authorize decides it.
      for (const permission of PERMISSION_KEYS) {
        if (permissionMeta(permission).resourceKinds.join() !== 'TENANT') continue;
        expect({ permission, state: map.tenant[permission] }).toEqual({
          permission,
          state: await authorizedState(ctxOf(accountId), permission, tenantRef, tenantFacts),
        });
      }
    }
    expect((await capabilitiesOf(MANAGER, [], true)).tenant).toMatchObject({
      'roles.manage': 'ALLOWED',
      'execution.read': 'ALLOWED',
      'approval.decide': 'DENIED',
    });
    expect((await capabilitiesOf(PARTICIPANT, [], true)).tenant).toMatchObject({
      'roles.manage': 'DENIED',
      'procedure.read': 'ALLOWED',
      'execution.read': 'CONDITIONAL',
      'approval.decide': 'DENIED',
    });
    expect((await capabilitiesOf(APPROVER, [], true)).tenant).toMatchObject({
      'execution.read': 'CONDITIONAL',
      'approval.decide': 'ALLOWED',
    });
    expect((await capabilitiesOf(PARTICIPANT, [])).tenant).toEqual({});
  });

  it('marks a controlled action INDETERMINATE when groups cannot be confirmed fresh', async () => {
    const member = '557058:group-member';
    await addUser(member, ['grp-approvers'], 120_000);
    await assign('APPROVER', { group: 'grp-approvers' });
    await bump();
    clock.advance(5_001);
    const ref = approval({ participants: [member] });

    const map = await capabilitiesOf(member, [ref]);
    expect(actionsOf(map, ref)).toEqual({
      'execution.read': { state: 'ALLOWED' },
      'approval.decide': { state: 'INDETERMINATE' },
    });
    expect(await authorizedState(ctxOf(member), 'approval.decide', ref, facts.get(ref.id))).toBe(
      'INDETERMINATE',
    );
  });

  it('conceals exactly what safe denial conceals, with no resource content (S03-AC-023)', async () => {
    const ctx = ctxOf(PARTICIPANT);
    const mine = approval({ participants: [PARTICIPANT] });
    const theirs = approval({ participants: [OTHER] });
    const denialOf = async (ref: ResourceRef) => {
      const check = {
        permission: 'approval.decide' as const,
        resource: ref,
        facts: facts.get(ref.id),
      };
      const decision = await inTenant((tx) =>
        authorization.authz.authorize(ctx, check.permission, ref, check.facts, {
          tx,
          controlled: true,
        }),
      );
      return inTenant((tx) =>
        shapeDenialFor(authorization.authz, ctx, { ...check, decision }, { tx, controlled: true }),
      );
    };

    const concealed = await denialOf(theirs);
    expect(concealed).toEqual({
      code: 'NOT_FOUND',
      messageKey: ERROR_CATALOG.NOT_FOUND.messageKey,
      message: MESSAGES_EN[ERROR_CATALOG.NOT_FOUND.messageKey],
      reason: 'CONCEALED',
    });
    const forbidden = await denialOf(mine);
    expect(forbidden).toMatchObject({
      code: 'FORBIDDEN',
      messageKey: 'pos.authz.noGrant',
      remediation: { kind: 'CONTACT_ROLE', roleKey: 'finance-approvers' },
    });
    const body = JSON.stringify(forbidden);
    const execution = facts.get(mine.id);
    const tokens = [PARTICIPANT, OTHER, mine.id, 'financeApproval'];
    if (execution?.kind === 'APPROVAL') tokens.push(execution.execution.runId, execution.stepId);
    for (const token of tokens) expect(body).not.toContain(token);

    const map = await capabilitiesOf(PARTICIPANT, [mine, theirs]);
    expect(map.resources.map((resource) => resource.ref)).toEqual([mine]);
  });
});

describe('the getMyCapabilities query', () => {
  const noAudit = () => Promise.reject(new Error('getMyCapabilities writes no audit'));
  const busOf = () =>
    new QueryBus({
      registry: new QueryRegistry()
        .registerKernel(getMyCapabilitiesQuery(authorization.capabilities))
        .seal(),
      db: tdb.db,
      flags: new FakeFlagReader(),
      authz: authorization.authz,
      cursors: new CursorCodec(new Secret([{ kid: 'k1', key: new Uint8Array(32).fill(7) }]), clock),
      audit: { append: noAudit },
      clock,
    });
  const query = (bus: QueryBus, accountId: string, params: unknown) =>
    bus.execute({
      routeName: 'getMyCapabilities',
      body: { query: 'getMyCapabilities', schemaVersion: '1', params },
      ctx: ctxOf(accountId),
    });

  it('answers through the bus in its read transaction, batching facts per kind', async () => {
    const refs = [
      approval({ participants: [PARTICIPANT] }),
      approval({ participants: [PARTICIPANT] }),
      { kind: 'PROCEDURE', id: ids.next('prc') } as const,
    ];
    const answer = await query(busOf(), PARTICIPANT, { resources: refs, includeTenant: true });
    const direct = await capabilitiesOf(PARTICIPANT, refs, true);
    expect(answer.result).toEqual({ ...direct, resources: [...direct.resources] });
    expect(loads).toEqual({ APPROVAL: [2, 2], PROCEDURE: [1, 1] });
  });

  it('refuses more than 100 resources before reading anything', async () => {
    const refs = Array.from({ length: 101 }, () => ({ kind: 'APPROVAL', id: ids.next('apr') }));
    const error: unknown = await query(busOf(), PARTICIPANT, { resources: refs }).catch(
      (e: unknown) => e,
    );
    expect(error).toBeInstanceOf(StageRejection);
    expect(error).toMatchObject({ stage: 'S4', code: 'VALIDATION_FAILED' });
    expect(loads).toEqual({});
  });

  it('answers 50 resources within 300 ms at p95 (S03 design §10)', async () => {
    const refs = Array.from({ length: 50 }, () => approval({ participants: [APPROVER] }));
    const bus = busOf();
    for (let i = 0; i < 3; i += 1) await query(bus, APPROVER, { resources: refs });
    const durations: number[] = [];
    for (let i = 0; i < 40; i += 1) {
      const started = performance.now();
      const answer = await query(bus, APPROVER, { resources: refs, includeTenant: true });
      durations.push(performance.now() - started);
      expect((answer.result as CapabilityMap).resources).toHaveLength(50);
    }
    durations.sort((a, b) => a - b);
    const p95 = durations[Math.ceil(durations.length * 0.95) - 1] ?? Infinity;
    expect(p95).toBeLessThanOrEqual(300);
  });
});
