import { createGatewayCore, createJiraClient } from '@procedureos/atlassian-gateway';
import type {
  AtlassianTransport,
  GatewayCall,
  JiraClient,
  TransportRequest,
  TransportResponse,
} from '@procedureos/atlassian-gateway';
import { IAM_EVENTS, TENANCY_EVENTS, buildEventRegistry } from '@procedureos/contracts';
import type { Principal, TenantId, TrustedContext } from '@procedureos/contracts';
import {
  CursorCodec,
  KernelError,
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
import { previewRoleMappingQuery } from '../../src/modules/iam/index.js';
import type { RoleMappingResolutionEvent } from '../../src/modules/iam/index.js';
import { bumpPolicyVersion } from '../../src/modules/iam/app/policy-versioning.js';
import { TenancyTenantResolver } from '../../src/modules/tenancy/index.js';

/**
 * T03-017: `resolveRoleMapping` and `previewRoleMapping` over the stored policy (S03-AC-026
 * OFFLINE; S03-DR-037/038/040), with group expansion through a scripted S15 gateway. Mappings are
 * seeded in SQL here to isolate the resolver; `iam-role-mapping-commands.test.ts` proves the same
 * through the mapping commands.
 */
const ids = new UlidGenerator();
const outbox = new KernelOutboxWriter({
  ids,
  events: buildEventRegistry([...TENANCY_EVENTS, ...IAM_EVENTS]),
});
const ADMIN = '557058:admin';
const BY_ADMIN = `user:${ADMIN}`;
const F = '557058:f';
const G = 'grp-finance';
const VALID_FROM = '2026-01-01T00:00:00.000Z';

/** What Atlassian knows: group members by group ID; a group missing here answers 404. */
type Upstream = { members: Map<string, string[]>; calls: TransportRequest[] };

function reply(status: number, body?: unknown) {
  const bytes = body === undefined ? null : new TextEncoder().encode(JSON.stringify(body));
  const response: TransportResponse = {
    status,
    headers: { get: () => null },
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

/** Jira’s group-member endpoint over `upstream`, offset-paged. */
function scriptedTransport(upstream: Upstream): AtlassianTransport {
  return {
    kind: 'FORGE_REMOTE',
    send(request) {
      upstream.calls.push(request);
      const members = upstream.members.get(request.query?.['groupId'] ?? '');
      if (request.path !== '/rest/api/3/group/member' || members === undefined) return reply(404);
      const startAt = Number(request.query?.['startAt']);
      const end = Math.min(members.length, startAt + Number(request.query?.['maxResults']));
      return reply(200, {
        startAt,
        isLast: end >= members.length,
        values: members.slice(startAt, end).map((accountId) => ({
          accountId,
          accountType: 'atlassian',
          active: true,
          displayName: `Name of ${accountId}`,
        })),
      });
    },
  };
}

let tdb: TestDatabase;
let clock: FixedClock;
let tenantId: TenantId;
let upstream: Upstream;
let authorization: ComposedAuthorization;
let resolutions: RoleMappingResolutionEvent[];

const ctxOf = (principal: Principal = { type: 'USER', accountId: ADMIN }): TrustedContext =>
  trustedContext({ tenantId, cloudId: 'cloud-a', principal, correlationId: ids.next('cor') });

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

async function bump(): Promise<void> {
  await tdb.db.withTenantTx(ctxOf(), {}, (tx) =>
    bumpPolicyVersion(
      tx,
      { ids, outbox },
      {
        tenantId,
        cause: 'MEMBER_CHANGED',
        command: 'archiveRoleMapping',
        correlationId: ids.next('cor'),
        createdBy: BY_ADMIN,
        now: clock.now(),
      },
    ),
  );
}

async function addUser(accountId: string, status: string, displayName: string | null = null) {
  await tdb.postgres.sql(
    `INSERT INTO public.tenant_users (tenant_id, account_id, account_type, status, display_name_cache)
     VALUES ($1, $2, 'atlassian', $3, $4)`,
    [tenantId, accountId, status, displayName],
  );
}

/** The administrator's ORG_ADMIN role (`tenant.admin`, which implies `roles.manage`). */
async function makeAdmin(accountId: string) {
  await tdb.postgres.sql(
    `INSERT INTO public.role_members (id, tenant_id, role_id, principal_type, principal_id,
       valid_from, granted_by, granted_at)
     SELECT $1, $2, r.id, 'USER', $3, $4, $5, now()
       FROM public.roles r WHERE r.tenant_id = $2 AND r.key = 'ORG_ADMIN'`,
    [ids.next('rmb'), tenantId, accountId, VALID_FROM, BY_ADMIN],
  );
}

/** A role mapping and its members, as the mapping commands will write them. */
async function mapping(
  key: string,
  members: { user?: string; group?: string; grant?: boolean; name?: string }[],
): Promise<string> {
  const mappingId = ids.next('rmp');
  await tdb.postgres.sql(
    `INSERT INTO public.role_mappings (id, tenant_id, key, name, purpose, required_permissions,
       created_by)
     VALUES ($1, $2, $3, $3, 'APPROVAL', ARRAY['approval.decide'], $4)`,
    [mappingId, tenantId, key, BY_ADMIN],
  );
  for (const member of members) {
    await tdb.postgres.sql(
      `INSERT INTO public.role_members (id, tenant_id, role_mapping_id, principal_type,
         principal_id, principal_display_cache, member_decision_grant, valid_from, granted_by,
         granted_at)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, now())`,
      [
        ids.next('rmb'),
        tenantId,
        mappingId,
        member.group === undefined ? 'USER' : 'GROUP',
        member.group ?? member.user,
        member.name ?? null,
        member.grant ?? false,
        VALID_FROM,
        BY_ADMIN,
      ],
    );
  }
  return mappingId;
}

const resolve = (key: string, expandGroups = false, ctx = ctxOf()) =>
  authorization.roleMappings.resolveRoleMapping(ctx, key, clock.now(), { expandGroups });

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
  upstream = { members: new Map(), calls: [] };
  const core = createGatewayCore({ transport: scriptedTransport(upstream), clock });
  const jira = (call: GatewayCall): JiraClient => createJiraClient({ core, clock }, call);
  resolutions = [];
  authorization = composeAuthorization({
    db: tdb.db,
    clock,
    jira,
    onRoleMappingResolution: (event) => resolutions.push(event),
  });
});

describe('resolveRoleMapping (S03-AC-026 OFFLINE)', () => {
  it('resolves F and G, is UNMAPPED for an unknown key and again after archive', async () => {
    const mappingId = await mapping('finance-approvers', [{ user: F }, { group: G, grant: true }]);
    await addUser(F, 'ACTIVE');
    await bump();

    const resolved = await resolve('finance-approvers');
    expect(resolved).toEqual({
      mappingKey: 'finance-approvers',
      mappingId,
      status: 'RESOLVED',
      policyVersionId: expect.stringMatching(/^apv_/) as unknown,
      resolvedAt: clock.now(),
      requiredPermissions: ['approval.decide'],
      users: [{ accountId: F, via: 'DIRECT', memberDecisionGrant: false, active: true }],
      groups: [{ groupId: G, memberDecisionGrant: true, expanded: false, truncated: false }],
    });
    // Resolution without expansion never calls Atlassian.
    expect(upstream.calls).toEqual([]);

    expect(await resolve('compliance')).toMatchObject({
      mappingKey: 'compliance',
      status: 'UNMAPPED',
      users: [],
      groups: [],
    });

    await tdb.postgres.sql(
      `UPDATE public.role_mappings SET status = 'ARCHIVED' WHERE tenant_id = $1 AND id = $2`,
      [tenantId, mappingId],
    );
    await bump();
    clock.advance(5_001);
    const archived = await resolve('finance-approvers');
    expect(archived).toMatchObject({ status: 'UNMAPPED', users: [], groups: [] });
    expect(archived.policyVersionId).not.toBe(resolved.policyVersionId);
    expect(archived).not.toHaveProperty('mappingId');
    expect(resolutions.map((r) => r.status)).toEqual(['RESOLVED', 'UNMAPPED', 'UNMAPPED']);
  });

  it('refuses the key case variant Finance-Approvers', async () => {
    await mapping('finance-approvers', [{ user: F }]);
    await bump();
    const error: unknown = await resolve('Finance-Approvers').catch((e: unknown) => e);
    expect(error).toBeInstanceOf(KernelError);
    expect(error).toMatchObject({ code: 'VALIDATION_FAILED' });
  });

  it('is EMPTY when no member is valid now, and reports inactive accounts', async () => {
    await mapping('compliance', []);
    await mapping('auditors', [{ user: F }, { user: '557058:gone' }, { user: '557058:new' }]);
    await addUser(F, 'ACTIVE');
    await addUser('557058:gone', 'INACTIVE');
    await bump();
    expect(await resolve('compliance')).toMatchObject({ status: 'EMPTY' });
    const { users } = await resolve('auditors');
    expect(users.map((u) => [u.accountId, u.active])).toEqual([
      [F, true],
      ['557058:gone', false],
      ['557058:new', true],
    ]);
  });
});

describe('group expansion through the gateway (S03-DR-038)', () => {
  it('lists up to 200 members per group, flags truncation, and is PARTIAL on a failure', async () => {
    const big = Array.from({ length: 250 }, (_, i) => `557058:m${String(i).padStart(3, '0')}`);
    upstream.members.set(G, [F, ...big]);
    await mapping('finance-approvers', [
      { user: F },
      { group: G, grant: true },
      { group: 'grp-deleted' },
    ]);
    await bump();

    const resolved = await resolve('finance-approvers', true);
    expect(resolved.status).toBe('PARTIAL');
    expect(resolved.groups).toEqual([
      { groupId: G, memberDecisionGrant: true, expanded: true, truncated: true },
      { groupId: 'grp-deleted', memberDecisionGrant: false, expanded: false, truncated: false },
    ]);
    // F is listed once, directly; 199 more come through G.
    expect(resolved.users[0]).toEqual({
      accountId: F,
      via: 'DIRECT',
      memberDecisionGrant: false,
      active: true,
    });
    expect(resolved.users).toHaveLength(200);
    expect(resolved.users[1]).toEqual({
      accountId: big[0],
      via: 'GROUP',
      groupId: G,
      memberDecisionGrant: true,
      active: true,
    });
    const groupCalls = upstream.calls.filter((c) => c.query?.['groupId'] === G);
    expect(groupCalls.map((c) => c.query?.['startAt'])).toEqual(['0', '50', '100', '150']);
    expect(resolutions).toEqual([{ status: 'PARTIAL', expanded: true }]);
  });
});

describe('the previewRoleMapping query', () => {
  const noAudit = () => Promise.reject(new Error('previewRoleMapping writes no read audit'));
  const busOf = () =>
    new QueryBus({
      registry: new QueryRegistry()
        .register(previewRoleMappingQuery(authorization.roleMappings))
        .seal(),
      db: tdb.db,
      flags: new FakeFlagReader(),
      authz: authorization.authz,
      cursors: new CursorCodec(new Secret([{ kid: 'k1', key: new Uint8Array(32).fill(7) }]), clock),
      audit: { append: noAudit },
      clock,
    });
  const preview = (accountId: string, params: unknown) =>
    busOf().execute({
      routeName: 'previewRoleMapping',
      body: { query: 'previewRoleMapping', schemaVersion: '1', params },
      ctx: ctxOf({ type: 'USER', accountId }),
    });

  beforeEach(async () => {
    await makeAdmin(ADMIN);
    await addUser(ADMIN, 'ACTIVE');
    await addUser(F, 'ACTIVE', 'Fiona Finance');
    await mapping('finance-approvers', [{ user: F }, { group: G, grant: true, name: 'Finance' }]);
    await bump();
    upstream.members.set(G, ['557058:g1']);
  });

  it('shows an administrator the mapping with display names, as they may read them', async () => {
    const { result } = await preview(ADMIN, {
      mappingKey: 'finance-approvers',
      expandGroups: true,
    });
    expect(result).toMatchObject({
      status: 'RESOLVED',
      users: [
        { accountId: F, via: 'DIRECT', displayName: 'Fiona Finance' },
        { accountId: '557058:g1', via: 'GROUP', groupId: G, displayName: 'Name of 557058:g1' },
      ],
      groups: [{ groupId: G, expanded: true, truncated: false, displayName: 'Finance' }],
    });
  });

  it('refuses a case variant at S4 and a caller without roles.manage', async () => {
    const variant: unknown = await preview(ADMIN, { mappingKey: 'Finance-Approvers' }).catch(
      (e: unknown) => e,
    );
    expect(variant).toBeInstanceOf(StageRejection);
    expect(variant).toMatchObject({ stage: 'S4', code: 'VALIDATION_FAILED' });

    await addUser('557058:member', 'ACTIVE');
    const denied: unknown = await preview('557058:member', {
      mappingKey: 'finance-approvers',
    }).catch((e: unknown) => e);
    expect(denied).toBeInstanceOf(StageRejection);
    expect(denied).toMatchObject({ code: 'FORBIDDEN' });
    expect(upstream.calls).toEqual([]);
  });
});
