import { createGatewayCore, createJiraClient } from '@procedureos/atlassian-gateway';
import type {
  AtlassianTransport,
  GatewayCall,
  JiraClient,
  TransportRequest,
  TransportResponse,
} from '@procedureos/atlassian-gateway';
import { IAM_EVENTS, TENANCY_EVENTS, buildEventRegistry } from '@procedureos/contracts';
import type {
  AuthorizationService,
  AuthzFacts,
  PermissionKey,
  ResourceRef,
  TenantId,
  TrustedContext,
} from '@procedureos/contracts';
import { KernelOutboxWriter, UlidGenerator } from '@procedureos/kernel';
import {
  FIT_TEST,
  FixedClock,
  createTestDatabase,
  trustedContext,
} from '@procedureos/kernel/testing';
import type { TestDatabase } from '@procedureos/kernel/testing';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { composeAuthorization } from '../../src/composition/iam.js';
import type { AuthzDecisionEvent, GroupLookupEvent } from '../../src/modules/iam/index.js';
import { GroupsUnavailableError } from '../../src/modules/iam/index.js';
import { bumpPolicyVersion } from '../../src/modules/iam/app/policy-versioning.js';
import { TenancyTenantResolver } from '../../src/modules/tenancy/index.js';

/**
 * T03-015: the identity directory over the stored policy and a scripted S15 gateway (S03-AC-011
 * OFFLINE; S03-DR-022/025/026). The LIVE group case runs on the dev site.
 */
const ids = new UlidGenerator();
const outbox = new KernelOutboxWriter({
  ids,
  events: buildEventRegistry([...TENANCY_EVENTS, ...IAM_EVENTS]),
});
const ADMIN = 'user:557058:admin';
const U = '557058:u';
const REQUESTER = '557058:requester';
const G = 'grp-supplier-quality';
const VALID_FROM = '2026-01-01T00:00:00.000Z';

/** What Atlassian knows, and how it fails, as the scripted transport answers it. */
type Upstream = {
  groups: Map<string, string[]>;
  accounts: Map<string, { accountType: string; active: boolean }>;
  /** Replaces the next answers in order, e.g. a 429 or a 503. */
  faults: { status: number; headers?: Record<string, string> }[];
  calls: TransportRequest[];
};

function reply(status: number, body?: unknown, headers: Record<string, string> = {}) {
  const bytes = body === undefined ? null : new TextEncoder().encode(JSON.stringify(body));
  const response: TransportResponse = {
    status,
    headers: { get: (name) => headers[name.toLowerCase()] ?? null },
    body:
      bytes === null
        ? null
        : new ReadableStream<Uint8Array>({
            start(controller) {
              controller.enqueue(bytes);
              controller.close();
            },
          }),
  };
  return Promise.resolve(response);
}

/** Jira’s user and user-groups endpoints over `upstream`. */
function scriptedTransport(upstream: Upstream): AtlassianTransport {
  return {
    kind: 'FORGE_REMOTE',
    send(request) {
      upstream.calls.push(request);
      const fault = upstream.faults.shift();
      if (fault !== undefined) return reply(fault.status, undefined, fault.headers);
      const accountId = request.query?.['accountId'] ?? '';
      if (request.path === '/rest/api/3/user/groups') {
        const groups = upstream.groups.get(accountId) ?? [];
        return reply(
          200,
          groups.map((groupId) => ({ name: groupId, groupId })),
        );
      }
      if (request.path === '/rest/api/3/user') {
        const account = upstream.accounts.get(accountId);
        return account === undefined ? reply(404) : reply(200, { accountId, ...account });
      }
      return reply(404);
    },
  };
}

let tdb: TestDatabase;
let clock: FixedClock;
let tenantId: TenantId;
let upstream: Upstream;
let authz: Pick<AuthorizationService, 'authorize'>;
let decisions: AuthzDecisionEvent[];
let lookups: GroupLookupEvent[];

const ctxOf = (accountId = U): TrustedContext =>
  trustedContext({
    tenantId,
    cloudId: 'cloud-a',
    principal: { type: 'USER', accountId },
    correlationId: ids.next('cor'),
  });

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
  const tenant = await resolver.resolve(
    {
      cloudId: 'cloud-a',
      environmentId: FIT_TEST.environmentId,
      installationId: FIT_TEST.installationId,
    },
    {
      context: {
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
      },
      appId: FIT_TEST.appId,
      moduleType: 'jira:globalPage',
    },
  );
  if (tenant === null) throw new Error('no tenant provisioned');
  return tenant;
}

async function addUser(accountId: string, groups?: { ids: string[]; syncedAgoMs: number }) {
  const cache =
    groups === undefined
      ? null
      : JSON.stringify({
          groupIds: groups.ids,
          syncedAt: new Date(Date.parse(clock.now()) - groups.syncedAgoMs).toISOString(),
          truncated: false,
          source: 'GATEWAY',
        });
  await tdb.postgres.sql(
    `INSERT INTO public.tenant_users (tenant_id, account_id, account_type, status, group_memberships)
     VALUES ($1, $2, 'atlassian', 'ACTIVE', $3)
     ON CONFLICT (tenant_id, account_id) DO UPDATE SET group_memberships = EXCLUDED.group_memberships`,
    [tenantId, accountId, cache],
  );
}

async function storedUser(accountId: string) {
  const [row] = await tdb.postgres.sql<{
    account_type: string;
    status: string;
    group_memberships: unknown;
  }>(
    `SELECT account_type, status, group_memberships FROM public.tenant_users
      WHERE tenant_id = $1 AND account_id = $2`,
    [tenantId, accountId],
  );
  return row;
}

async function bump(): Promise<void> {
  await tdb.db.withTenantTx(ctxOf(), {}, (tx) =>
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

/** A role for a user or group, at tenant scope. */
async function assignRole(role: string, principal: { user?: string; group?: string }) {
  await tdb.postgres.sql(
    `INSERT INTO public.role_members (id, tenant_id, role_id, principal_type, principal_id,
       valid_from, granted_by, granted_at)
     SELECT $1, $2, r.id, $3, $4, $5, $6, now()
       FROM public.roles r WHERE r.tenant_id = $2 AND r.key = $7`,
    [
      ids.next('rmb'),
      tenantId,
      principal.group === undefined ? 'USER' : 'GROUP',
      principal.group ?? principal.user,
      VALID_FROM,
      ADMIN,
      role,
    ],
  );
}

/** The `supplier-quality` approval mapping with one member. */
async function supplierQuality(member: { user?: string; group?: string }) {
  const mappingId = ids.next('rmp');
  await tdb.postgres.sql(
    `INSERT INTO public.role_mappings (id, tenant_id, key, name, purpose, required_permissions,
       created_by)
     VALUES ($1, $2, 'supplier-quality', 'Supplier quality', 'APPROVAL', ARRAY['approval.decide'], $3)`,
    [mappingId, tenantId, ADMIN],
  );
  await tdb.postgres.sql(
    `INSERT INTO public.role_members (id, tenant_id, role_mapping_id, principal_type, principal_id,
       member_decision_grant, valid_from, granted_by, granted_at)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, now())`,
    [
      ids.next('rmb'),
      tenantId,
      mappingId,
      member.group === undefined ? 'USER' : 'GROUP',
      member.group ?? member.user,
      member.group !== undefined,
      VALID_FROM,
      ADMIN,
    ],
  );
}

const loaded = () => ({ loadedAt: clock.now(), loadedBy: 'test' });
const APPROVAL: ResourceRef = { kind: 'APPROVAL', id: 'apr_1' };
const approvalFacts = (): AuthzFacts => ({
  kind: 'APPROVAL',
  stepId: 'stp_1',
  nodeId: 'supplierApproval',
  approvalRoleBinding: 'role-mapping:supplier-quality',
  requiredApprovals: 1,
  existingApprovals: [],
  coveredPerformerAccountIds: [],
  approversOfRelatedNodes: {},
  execution: {
    runId: 'run_1',
    procedureId: 'prc_1',
    versionId: 'prv_1',
    requesterAccountId: REQUESTER,
    initiatorAccountId: REQUESTER,
    ownerAccountIds: [],
    participantAccountIds: [],
    procedureOwnerAccountIds: [],
    policies: {},
  },
  ...loaded(),
});

/** `decideApproval` at S9: controlled, in the command transaction. */
const decide = (accountId = U) => {
  const ctx = ctxOf(accountId);
  return tdb.db.withTenantTx(ctx, {}, (tx) =>
    authz.authorize(ctx, 'approval.decide', APPROVAL, approvalFacts(), { tx, controlled: true }),
  );
};

/** A non-controlled check outside any command, on the cached policy. */
const check = (permission: PermissionKey, accountId = U) => {
  const prc = 'prc_1';
  return authz.authorize(
    ctxOf(accountId),
    permission,
    { kind: 'PROCEDURE', id: prc },
    {
      kind: 'PROCEDURE',
      procedureId: prc,
      ownerAccountIds: [],
      ...loaded(),
    },
  );
};

const groupCalls = () => upstream.calls.filter((c) => c.path === '/rest/api/3/user/groups');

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
  upstream = { groups: new Map(), accounts: new Map(), faults: [], calls: [] };
  const core = createGatewayCore({ transport: scriptedTransport(upstream), clock });
  const jira = (call: GatewayCall): JiraClient => createJiraClient({ core, clock }, call);
  decisions = [];
  lookups = [];
  ({ authz } = composeAuthorization({
    db: tdb.db,
    clock,
    jira,
    onDecision: (event) => decisions.push(event),
    onGroupLookup: (event) => lookups.push(event),
  }));
});

describe('group membership through the gateway (S03-AC-011 OFFLINE)', () => {
  beforeEach(async () => {
    await assignRole('APPROVER', { group: G });
    await supplierQuality({ group: G });
    await bump();
    await addUser(U);
  });

  it('allows through G with its sync time, then denies 61 s after U left G', async () => {
    upstream.groups.set(U, [G]);
    const allowed = await decide();
    expect([allowed.allowed, allowed.reasons]).toEqual([true, ['GRANT_VIA_GROUP']]);
    expect(allowed.trace?.grantPath).toEqual([
      { via: 'ROLE', roleKey: 'APPROVER', scope: 'TENANT', constraint: 'ANY' },
      { via: 'GROUP', groupId: G, syncedAt: clock.now() },
      { via: 'ROLE_MAPPING', mappingKey: 'supplier-quality', memberDecisionGrant: true },
    ]);
    expect((await storedUser(U))?.group_memberships).toEqual({
      groupIds: [G],
      syncedAt: clock.now(),
      truncated: false,
      source: 'GATEWAY',
    });
    expect(groupCalls()).toHaveLength(1);

    // Within 60 s the cache serves; U's removal in Atlassian is not seen yet.
    upstream.groups.set(U, []);
    clock.advance(60_000);
    expect((await decide()).allowed).toBe(true);
    expect(groupCalls()).toHaveLength(1);

    clock.advance(1_000);
    const denied = await decide();
    expect([denied.allowed, denied.code, denied.reasons]).toEqual([
      false,
      'FORBIDDEN',
      ['NO_GRANT'],
    ]);
    expect(groupCalls()).toHaveLength(2);
    expect(lookups.map((e) => [e.freshnessClass, e.cacheAgeSeconds, e.outcome])).toEqual([
      ['controlled', null, 'ok'],
      ['controlled', 60, 'cached'],
      ['controlled', 61, 'ok'],
    ]);
  });

  it('fails a controlled decision with a 61 s cache while the gateway is down', async () => {
    await addUser(U, { ids: [G], syncedAgoMs: 61_000 });
    upstream.faults.push({ status: 503 });
    await expect(decide()).rejects.toBeInstanceOf(GroupsUnavailableError);
    // The kernel's S9 answers a thrown authorize with DEPENDENCY_UNAVAILABLE; nothing runs.
    expect(decisions.map((d) => [d.permission, d.decision, d.groupRefresh])).toEqual([
      ['approval.decide', 'ERROR', false],
    ]);
    expect(lookups.at(-1)).toEqual({
      freshnessClass: 'controlled',
      cacheAgeSeconds: 61,
      outcome: 'failed',
    });
    // The stale cache is left as it was.
    expect((await storedUser(U))?.group_memberships).toMatchObject({ groupIds: [G] });
  });

  it('honours a short Retry-After once, then the failure semantics', async () => {
    upstream.groups.set(U, [G]);
    upstream.faults.push({ status: 429, headers: { 'retry-after': '0' } });
    expect((await decide()).allowed).toBe(true);
    expect(groupCalls()).toHaveLength(2);

    clock.advance(61_000);
    upstream.faults.push(
      { status: 429, headers: { 'retry-after': '0' } },
      { status: 429, headers: { 'retry-after': '0' } },
    );
    await expect(decide()).rejects.toBeInstanceOf(GroupsUnavailableError);
    expect(groupCalls()).toHaveLength(4);

    upstream.faults.push({ status: 429, headers: { 'retry-after': '5' } });
    await expect(decide()).rejects.toBeInstanceOf(GroupsUnavailableError);
    expect(groupCalls()).toHaveLength(5);
  });
});

describe('stale tolerance for other evaluations (S03-DR-025)', () => {
  beforeEach(async () => {
    await assignRole('AUDITOR', { group: 'grp-audit' });
    await bump();
  });

  it('uses a cache up to an hour old when the gateway is down, then no groups', async () => {
    await addUser(U, { ids: ['grp-audit'], syncedAgoMs: 1_000_000 });
    upstream.faults.push({ status: 503 });
    const stale = await check('procedure.read');
    expect([stale.allowed, stale.reasons]).toEqual([true, ['GRANT_VIA_GROUP']]);

    await addUser(U, { ids: ['grp-audit'], syncedAgoMs: 3_601_000 });
    upstream.faults.push({ status: 503 });
    const expired = await check('procedure.read');
    expect([expired.allowed, expired.reasons]).toEqual([false, ['NO_GRANT']]);
    expect(lookups.map((e) => e.outcome)).toEqual(['stale_used', 'failed']);
  });

  it('refreshes a cache older than 900 s from a read-only check', async () => {
    await addUser(U, { ids: [], syncedAgoMs: 901_000 });
    upstream.groups.set(U, ['grp-audit']);
    expect((await check('procedure.read')).allowed).toBe(true);
    expect((await storedUser(U))?.group_memberships).toMatchObject({
      groupIds: ['grp-audit'],
      syncedAt: clock.now(),
    });
  });
});

describe('direct grants first (S03-DR-026)', () => {
  it('never asks the gateway when a direct grant and direct membership suffice', async () => {
    await assignRole('APPROVER', { user: U });
    await assignRole('AUDITOR', { group: 'grp-audit' });
    await supplierQuality({ user: U });
    await bump();
    // No group cache at all, and the gateway would fail if asked.
    await addUser(U);
    upstream.faults.push({ status: 503 });

    expect((await decide()).allowed).toBe(true);
    expect((await check('procedure.author')).reasons).toEqual(['NO_GRANT']);
    expect(upstream.calls).toHaveLength(0);
    expect(lookups).toEqual([]);
  });
});

describe('JIT directory entries (S03-DR-022)', () => {
  beforeEach(async () => {
    await assignRole('AUDITOR', { user: '557058:new' });
    await assignRole('AUDITOR', { user: '557058:customer' });
    await assignRole('AUDITOR', { user: '557058:unknown' });
    await bump();
  });

  it('adds an Atlassian account on its first request, once', async () => {
    upstream.accounts.set('557058:new', { accountType: 'atlassian', active: true });
    expect((await check('procedure.read', '557058:new')).allowed).toBe(true);
    expect(await storedUser('557058:new')).toEqual({
      account_type: 'atlassian',
      status: 'ACTIVE',
      group_memberships: null,
    });
    expect((await check('procedure.read', '557058:new')).allowed).toBe(true);
    expect(upstream.calls.map((c) => c.path)).toEqual(['/rest/api/3/user']);
  });

  it('records other account types and denies them; adds nobody Atlassian does not know', async () => {
    upstream.accounts.set('557058:customer', { accountType: 'customer', active: true });
    expect((await check('procedure.read', '557058:customer')).reasons).toEqual([
      'PRINCIPAL_INACTIVE',
    ]);
    expect((await storedUser('557058:customer'))?.account_type).toBe('customer');

    expect((await check('procedure.read', '557058:unknown')).reasons).toEqual([
      'PRINCIPAL_INACTIVE',
    ]);
    expect(await storedUser('557058:unknown')).toBeUndefined();
  });

  it('fails closed while Atlassian cannot say who the account is', async () => {
    upstream.faults.push({ status: 503 });
    await expect(check('procedure.read', '557058:new')).rejects.toMatchObject({
      code: 'SOURCE_UNAVAILABLE',
    });
    expect(await storedUser('557058:new')).toBeUndefined();
  });
});
