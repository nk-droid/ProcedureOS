import type { TenantId } from '@procedureos/contracts';
import { defineCommand } from '@procedureos/kernel';
import { createTestDatabase, trustedContext } from '@procedureos/kernel/testing';
import type { TestDatabase } from '@procedureos/kernel/testing';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { z } from 'zod';
import { startAdministrationApi } from './support/administration-api.js';
import type {
  AdministrationApi,
  ApiResponse,
  Caller,
  ScriptedSite,
} from './support/administration-api.js';

/**
 * T03-017: the role-mapping commands and queries over HTTP, as `main-api.ts` composes them
 * (S03-AC-026 and S03-AC-015 through mappings the commands manage; S03-DR-037–040, S03-DR-059;
 * ADM-004, IAM-004). The first administrator comes from the bootstrap claim (T03-016).
 */
const NOW = '2026-12-11T10:00:00.000Z';
const ADMIN = '557058:admin-0001';
const F = '557058:finance-0002';
const U = '557058:approver-0003';
const REQUESTER = '557058:requester-0004';
const STRANGER = '557058:unknown-0009';
const G = 'grp-finance-0001';
const FINANCE = 'finance-approvers';

/**
 * Stand-in for S11's `decideApproval` (not built yet): `approval.decide` on an approval node bound
 * to `role-mapping:finance-approvers`, `execution.read` to learn it exists, as the real command
 * will declare them. Every approval it records is kept here.
 */
const recorded: string[] = [];
const decideApproval = defineCommand({
  name: 'decideApproval',
  payload: z.strictObject({ approvalId: z.string().regex(/^apr_/) }),
  result: z.strictObject({ recorded: z.boolean() }),
  permission: 'approval.decide',
  readPermission: 'execution.read',
  resource: (_tx, { approvalId }, ctx) =>
    Promise.resolve({
      ref: { kind: 'APPROVAL', id: approvalId },
      facts: {
        kind: 'APPROVAL',
        stepId: 'stp_1',
        nodeId: 'financeApproval',
        approvalRoleBinding: `role-mapping:${FINANCE}`,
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
          participantAccountIds: [F, U],
          procedureOwnerAccountIds: [],
          policies: {},
        },
        loadedAt: ctx.receivedAt,
        loadedBy: 'test',
      },
    }),
  handler: (_ctx, { approvalId }) => {
    recorded.push(approvalId);
    return Promise.resolve({ result: { recorded: true }, revisions: {} });
  },
});

let tdb: TestDatabase;
let api: AdministrationApi;
let site: ScriptedSite;
let tenantId: TenantId;
let admin: Caller;
let adminMemberId: string;
const user = (accountId: string): Caller => ({ site, accountId });

beforeAll(async () => {
  tdb = await createTestDatabase();
  api = await startAdministrationApi(tdb, { now: NOW, extraCommands: [decideApproval] });
});

afterAll(async () => {
  await api.stop();
  await tdb.stop();
});

/** A fresh site whose installing user, a site administrator, has claimed administration. */
beforeEach(async () => {
  recorded.length = 0;
  site = api.site();
  for (const [accountId, name] of [
    [ADMIN, 'Ada Admin'],
    [F, 'Fiona Finance'],
    [U, 'Uma Approver'],
  ] as const) {
    site.accounts.set(accountId, name);
  }
  site.admins.add(ADMIN);
  site.groups.set(G, 'Finance team');
  admin = { site, accountId: ADMIN, userToken: true };
  const claimed = await api.command(admin, 'claimTenantAdministration', {});
  if (!claimed.body.ok) {
    throw new Error(`the bootstrap claim failed: ${JSON.stringify(claimed.body)}`);
  }
  adminMemberId = String(claimed.body.result?.['roleMemberId']);
  tenantId = await api.tenantOf(site);
  api.expirePolicyCache();
});

const sql = <T extends Record<string, unknown>>(text: string, params: readonly unknown[] = []) =>
  tdb.postgres.sql<T>(text, params);

const ok = (response: ApiResponse): Record<string, unknown> => {
  if (!response.body.ok) throw new Error(`refused: ${JSON.stringify(response.body)}`);
  return response.body.result ?? {};
};

const create = (payload: Record<string, unknown>, caller: Caller = admin) =>
  api.command(caller, 'createRoleMapping', payload);

const mappingExpected = (id: string, revision: number) => ({
  expected: [{ aggregate: 'role_mapping', id, revision }],
});

const update = (id: string, revision: number, payload: Record<string, unknown>) =>
  api.command(admin, 'updateRoleMapping', payload, mappingExpected(id, revision));

const archive = (id: string, revision: number, key = FINANCE, caller: Caller = admin) =>
  api.command(caller, 'archiveRoleMapping', { key }, mappingExpected(id, revision));

const addMember = (payload: Record<string, unknown>, caller: Caller = admin) =>
  api.command(caller, 'addRoleMappingMember', { mappingKey: FINANCE, ...payload }, {});

const removeMember = (roleMemberId: string, revision = 1, caller: Caller = admin) =>
  api.command(
    caller,
    'removeRoleMappingMember',
    { roleMemberId, reason: 'Left finance' },
    { expected: [{ aggregate: 'role_member', id: roleMemberId, revision }] },
  );

/** `finance-approvers` for approvals, and its ID. */
async function financeApprovers(): Promise<string> {
  return String(
    ok(await create({ key: FINANCE, name: 'Finance approvers', purpose: 'APPROVAL' }))[
      'roleMappingId'
    ],
  );
}

const versionNo = async () => {
  const [row] = await sql<{ n: string }>(
    'SELECT current_policy_version_no::text AS n FROM public.tenants WHERE id = $1',
    [tenantId],
  );
  return Number(row?.n);
};

/** Causes and commands of the policy versions after the bootstrap claim's. */
const versionsSinceClaim = () =>
  sql<{ cause: string; caused_by_command: string }>(
    `SELECT cause, caused_by_command FROM public.authorization_policy_versions
      WHERE tenant_id = $1 AND version_no > 2 ORDER BY version_no`,
    [tenantId],
  );

const events = (type: string) =>
  sql<{ data: Record<string, unknown> }>(
    `SELECT envelope->'data' AS data FROM kernel.outbox_events
      WHERE tenant_id = $1 AND event_type = $2 ORDER BY seq`,
    [tenantId, type],
  );

const adminAudits = (action: string) =>
  sql<{ payload: Record<string, unknown> }>(
    `SELECT payload FROM kernel.audit_events
      WHERE tenant_id = $1 AND kind = 'ADMIN' AND action = $2 ORDER BY seq`,
    [tenantId, action],
  );

const storedMapping = async (key = FINANCE) => {
  const [row] = await sql<{
    status: string;
    name: string;
    purpose: string;
    required_permissions: string[];
    revision: string;
  }>(
    `SELECT status, name, purpose, required_permissions, revision::text AS revision
       FROM public.role_mappings WHERE tenant_id = $1 AND key = $2`,
    [tenantId, key],
  );
  return row;
};

const activeMembers = (principalId: string) =>
  sql<{ id: string; member_decision_grant: boolean }>(
    `SELECT id, member_decision_grant FROM public.role_members
      WHERE tenant_id = $1 AND principal_id = $2 AND status = 'ACTIVE'
        AND role_mapping_id IS NOT NULL ORDER BY id`,
    [tenantId, principalId],
  );

const resolve = (key: string) =>
  api.authorization.roleMappings.resolveRoleMapping(
    trustedContext({
      tenantId,
      cloudId: site.cloudId,
      installationId: site.installationId,
      principal: { type: 'USER', accountId: ADMIN },
    }),
    key,
    api.clock.now(),
  );

describe('S03-AC-026: resolveRoleMapping over mappings the commands manage', () => {
  it('resolves F and G, is UNMAPPED for an unknown key and again after archive', async () => {
    const before = await versionNo();
    const created = await create({
      key: FINANCE,
      name: 'Finance approvers',
      description: 'Spend above 10k',
      purpose: 'APPROVAL',
    });
    expect(created.status).toBe(200);
    const mappingId = String(ok(created)['roleMappingId']);
    expect(created.body).toMatchObject({
      result: {
        roleMappingId: expect.stringMatching(/^rmp_/) as string,
        policyVersionId: expect.stringMatching(/^apv_/) as string,
      },
      revisions: { [`role_mapping:${mappingId}`]: 1 },
    });
    expect(await storedMapping()).toMatchObject({
      status: 'ACTIVE',
      purpose: 'APPROVAL',
      required_permissions: ['approval.decide'],
    });

    const direct = await addMember({ principal: { type: 'USER', id: F } });
    expect(direct.body).toMatchObject({ ok: true, result: { created: true } });
    const directId = String(ok(direct)['roleMemberId']);
    expect(direct.body.revisions).toEqual({ [`role_member:${directId}`]: 1 });
    const group = await addMember({
      principal: { type: 'GROUP', id: G },
      memberDecisionGrant: true,
    });
    expect(group.body.ok).toBe(true);
    expect(await versionNo()).toBe(before + 3);
    expect(await versionsSinceClaim()).toEqual([
      { cause: 'MAPPING_CHANGED', caused_by_command: 'createRoleMapping' },
      { cause: 'MAPPING_CHANGED', caused_by_command: 'addRoleMappingMember' },
      { cause: 'MAPPING_CHANGED', caused_by_command: 'addRoleMappingMember' },
    ]);
    expect(
      (await events('AuthorizationPolicyChanged')).slice(-3).map((e) => e.data['cause']),
    ).toEqual(['MAPPING_CHANGED', 'MAPPING_CHANGED', 'MAPPING_CHANGED']);
    expect((await events('RoleAssignmentChanged')).slice(-2).map((e) => e.data)).toEqual([
      {
        targetKind: 'ROLE_MAPPING',
        targetKey: FINANCE,
        roleMemberId: directId,
        principal: { type: 'USER', id: F },
        change: 'GRANTED',
        policyVersionId: ok(direct)['policyVersionId'],
      },
      expect.objectContaining({ principal: { type: 'GROUP', id: G }, change: 'GRANTED' }),
    ]);
    expect((await adminAudits('iam.roleMapping.created')).map((a) => a.payload)).toEqual([
      {
        roleMappingId: mappingId,
        key: FINANCE,
        name: 'Finance approvers',
        purpose: 'APPROVAL',
        requiredPermissions: ['approval.decide'],
        policyVersionId: ok(created)['policyVersionId'],
      },
    ]);
    expect((await adminAudits('iam.roleMapping.memberAdded')).map((a) => a.payload)).toEqual([
      expect.objectContaining({
        roleMemberId: directId,
        mappingKey: FINANCE,
        principal: { type: 'USER', id: F },
        memberDecisionGrant: false,
        validFrom: api.clock.now(),
        validUntil: null,
        selfGrantOfControlledMapping: false,
      }),
      expect.objectContaining({ principal: { type: 'GROUP', id: G }, memberDecisionGrant: true }),
    ]);

    api.expirePolicyCache();
    const resolved = await resolve(FINANCE);
    expect(resolved).toEqual({
      mappingKey: FINANCE,
      mappingId,
      status: 'RESOLVED',
      policyVersionId: ok(group)['policyVersionId'],
      resolvedAt: api.clock.now(),
      requiredPermissions: ['approval.decide'],
      users: [{ accountId: F, via: 'DIRECT', memberDecisionGrant: false, active: true }],
      groups: [{ groupId: G, memberDecisionGrant: true, expanded: false, truncated: false }],
    });
    expect(await resolve('compliance')).toMatchObject({ status: 'UNMAPPED', users: [] });

    const archived = await archive(mappingId, 1);
    expect(archived.body).toMatchObject({
      ok: true,
      result: { roleMappingId: mappingId },
      revisions: { [`role_mapping:${mappingId}`]: 2 },
    });
    expect((await versionsSinceClaim()).at(-1)).toEqual({
      cause: 'MAPPING_CHANGED',
      caused_by_command: 'archiveRoleMapping',
    });
    expect(await adminAudits('iam.roleMapping.archived')).toHaveLength(1);
    api.expirePolicyCache();
    expect(await resolve(FINANCE)).toMatchObject({ status: 'UNMAPPED', users: [], groups: [] });
    // The members stay as they were: archiving is not removal.
    expect(await activeMembers(F)).toHaveLength(1);
  });

  it('refuses the key case variant Finance-Approvers on every command', async () => {
    const mappingId = await financeApprovers();
    const refusals = [
      await create({ key: 'Finance-Approvers', name: 'Finance', purpose: 'APPROVAL' }),
      await update(mappingId, 1, { key: 'Finance-Approvers', name: 'Finance' }),
      await archive(mappingId, 1, 'Finance-Approvers'),
      await addMember({ mappingKey: 'Finance-Approvers', principal: { type: 'USER', id: F } }),
      await api.query(admin, 'getRoleMapping', { mappingKey: 'Finance-Approvers' }),
    ];
    for (const refused of refusals) {
      expect([refused.status, refused.body.error?.code]).toEqual([400, 'VALIDATION_FAILED']);
    }
    expect(await storedMapping()).toMatchObject({ status: 'ACTIVE', revision: '1' });
  });
});

describe('S03-AC-015: an approver outside the bound mapping', () => {
  it('is FORBIDDEN with a DENY audit and no approval; a member decides; archive blocks', async () => {
    for (const accountId of [F, U]) {
      ok(
        await api.command(admin, 'assignRole', {
          roleKey: 'APPROVER',
          principal: { type: 'USER', id: accountId },
        }),
      );
    }
    const mappingId = await financeApprovers();
    ok(await addMember({ principal: { type: 'USER', id: F } }));
    ok(await addMember({ principal: { type: 'GROUP', id: G }, memberDecisionGrant: true }));
    api.expirePolicyCache();

    const denied = await api.command(user(U), 'decideApproval', { approvalId: 'apr_1' });
    expect([denied.status, denied.body.error?.code]).toEqual([403, 'FORBIDDEN']);
    expect(recorded).toEqual([]);
    const [audit] = await sql<Record<string, unknown>>(
      `SELECT kind, result, error_code, rejection_stage, evaluated_principal,
              authz_reasons
         FROM kernel.audit_events WHERE tenant_id = $1 AND correlation_id = $2`,
      [tenantId, denied.correlationId],
    );
    expect(audit).toEqual({
      kind: 'REJECTION',
      result: 'REJECTED',
      error_code: 'FORBIDDEN',
      rejection_stage: 'S9',
      evaluated_principal: `user:${U}`,
      authz_reasons: ['NOT_IN_ROLE_MAPPING'],
    });

    const allowed = await api.command(user(F), 'decideApproval', { approvalId: 'apr_1' });
    expect(allowed.body).toMatchObject({ ok: true, result: { recorded: true } });
    expect(recorded).toEqual(['apr_1']);
    const [decided] = await sql<{ kind: string; controlled: boolean }>(
      'SELECT kind, controlled FROM kernel.audit_events WHERE tenant_id = $1 AND correlation_id = $2',
      [tenantId, allowed.correlationId],
    );
    expect(decided).toEqual({ kind: 'COMMAND', controlled: true });

    ok(await archive(mappingId, 1));
    api.expirePolicyCache();
    const unmapped = await api.command(user(F), 'decideApproval', { approvalId: 'apr_2' });
    expect(unmapped.body.error?.code).toBe('FORBIDDEN');
    const [blocked] = await sql<{ authz_reasons: string[] }>(
      'SELECT authz_reasons FROM kernel.audit_events WHERE tenant_id = $1 AND correlation_id = $2',
      [tenantId, unmapped.correlationId],
    );
    expect(blocked?.authz_reasons).toEqual(['ROLE_MAPPING_UNMAPPED']);
    expect(recorded).toEqual(['apr_1']);
  });
});

describe('createRoleMapping and updateRoleMapping (T03-017)', () => {
  it('refuses a key the tenant has, active or archived', async () => {
    const mappingId = await financeApprovers();
    const taken = await create({ key: FINANCE, name: 'Again', purpose: 'TASK' });
    expect(taken.body.error).toMatchObject({
      code: 'VALIDATION_FAILED',
      fieldErrors: [{ path: 'payload.key', code: 'CUSTOM:KEY_TAKEN' }],
    });
    ok(await archive(mappingId, 1));
    const archived = await create({ key: FINANCE, name: 'Again', purpose: 'TASK' });
    expect(archived.body.error?.fieldErrors).toMatchObject([
      { path: 'payload.key', code: 'CUSTOM:KEY_ARCHIVED' },
    ]);
  });

  it('stores required permissions per purpose, or as given without duplicates', async () => {
    ok(await create({ key: 'line-crew', name: 'Line crew', purpose: 'TASK' }));
    ok(await create({ key: 'quality-leads', name: 'Quality leads', purpose: 'BOTH' }));
    ok(
      await create({
        key: 'auditors',
        name: 'Auditors',
        purpose: 'APPROVAL',
        requiredPermissions: ['execution.read', 'approval.decide', 'execution.read'],
      }),
    );
    expect((await storedMapping('line-crew'))?.required_permissions).toEqual([]);
    expect((await storedMapping('quality-leads'))?.required_permissions).toEqual([
      'approval.decide',
    ]);
    expect((await storedMapping('auditors'))?.required_permissions).toEqual([
      'approval.decide',
      'execution.read',
    ]);
  });

  it('renames without a new policy version, and re-purposes with one', async () => {
    const mappingId = await financeApprovers();
    const versions = await versionNo();
    const renamed = await update(mappingId, 1, { key: FINANCE, name: 'Finance sign-off' });
    expect(renamed.body).toMatchObject({
      ok: true,
      revisions: { [`role_mapping:${mappingId}`]: 2 },
    });
    expect(await versionNo()).toBe(versions);
    expect(await storedMapping()).toMatchObject({ name: 'Finance sign-off', revision: '2' });

    // A task mapping now: the purpose's defaults replace the required permissions.
    const repurposed = await update(mappingId, 2, { key: FINANCE, purpose: 'TASK' });
    expect(repurposed.body.ok).toBe(true);
    expect(await versionNo()).toBe(versions + 1);
    expect(await storedMapping()).toMatchObject({ purpose: 'TASK', required_permissions: [] });
    expect((await adminAudits('iam.roleMapping.updated')).map((a) => a.payload)).toEqual([
      expect.objectContaining({ changedFields: ['name'], name: 'Finance sign-off' }),
      expect.objectContaining({
        changedFields: ['purpose', 'requiredPermissions'],
        purpose: 'TASK',
        requiredPermissions: [],
      }),
    ]);

    // Nothing changes: nothing is written.
    const same = await update(mappingId, 3, { key: FINANCE, purpose: 'TASK' });
    expect(same.body).toMatchObject({ ok: true, revisions: {} });
    expect(await storedMapping()).toMatchObject({ revision: '3' });
  });

  it('needs something to change, the mapping in expected at its revision, and an active one', async () => {
    const mappingId = await financeApprovers();
    expect((await update(mappingId, 1, { key: FINANCE })).body.error?.fieldErrors).toMatchObject([
      { path: 'payload', code: 'CUSTOM:NOTHING_TO_UPDATE' },
    ]);
    expect((await update(mappingId, 7, { key: FINANCE, name: 'x' })).body.error?.code).toBe(
      'CONFLICT_STALE_REVISION',
    );
    const unnamed = await api.command(admin, 'updateRoleMapping', { key: FINANCE, name: 'x' });
    expect(unnamed.body.error?.code).toBe('VALIDATION_FAILED');
    ok(await archive(mappingId, 1));
    expect((await update(mappingId, 2, { key: FINANCE, name: 'x' })).body.error).toMatchObject({
      code: 'VALIDATION_FAILED',
      fieldErrors: [{ path: 'payload.key', code: 'CUSTOM:ROLE_MAPPING_ARCHIVED' }],
    });
    expect((await archive(mappingId, 2)).body.error?.code).toBe('PRECONDITION_FAILED');
    expect(
      (await update(mappingId, 1, { key: 'no-such-mapping', name: 'x' })).body.error?.code,
    ).toBe('NOT_FOUND');
  });

  it('refuses callers without roles.manage, and leaves the policy as it was', async () => {
    const versions = await versionNo();
    const refused = await create(
      { key: FINANCE, name: 'Finance approvers', purpose: 'APPROVAL' },
      user(U),
    );
    expect(refused.body.error?.code).toBe('FORBIDDEN');
    expect(await storedMapping()).toBeUndefined();
    expect(await versionNo()).toBe(versions);
  });
});

describe('addRoleMappingMember and removeRoleMappingMember (T03-017)', () => {
  beforeEach(async () => {
    await financeApprovers();
  });

  it('returns an identical member as it is, and replaces one whose decision grant changes', async () => {
    const first = ok(await addMember({ principal: { type: 'GROUP', id: G } }));
    const versions = await versionNo();
    const again = await addMember({ principal: { type: 'GROUP', id: G } });
    expect(again.body).toMatchObject({
      ok: true,
      result: { roleMemberId: first['roleMemberId'], created: false },
      revisions: {},
    });
    expect(await versionNo()).toBe(versions);

    const granted = ok(
      await addMember({ principal: { type: 'GROUP', id: G }, memberDecisionGrant: true }),
    );
    expect(granted['roleMemberId']).not.toBe(first['roleMemberId']);
    expect(await activeMembers(G)).toEqual([
      { id: granted['roleMemberId'], member_decision_grant: true },
    ]);
    const [replaced] = await sql<{ status: string; revocation_reason: string }>(
      'SELECT status, revocation_reason FROM public.role_members WHERE id = $1',
      [first['roleMemberId']],
    );
    expect(replaced).toEqual({
      status: 'REVOKED',
      revocation_reason: 'Replaced: the member decision grant changed.',
    });
    expect((await events('RoleAssignmentChanged')).at(-1)?.data).toMatchObject({
      roleMemberId: granted['roleMemberId'],
      change: 'UPDATED',
    });
  });

  it('refuses a decision grant for a user, unknown accounts, an ended validity and unknown keys', async () => {
    const userGrant = await addMember({
      principal: { type: 'USER', id: F },
      memberDecisionGrant: true,
    });
    expect(userGrant.body.error).toMatchObject({
      code: 'VALIDATION_FAILED',
      fieldErrors: [{ path: 'payload.memberDecisionGrant', code: 'CUSTOM:GROUPS_ONLY' }],
    });
    const unknown = await addMember({ principal: { type: 'USER', id: STRANGER } });
    expect(unknown.body.error?.fieldErrors).toMatchObject([
      { path: 'payload.principal.id', code: 'CUSTOM:UNKNOWN_ACCOUNT' },
    ]);
    const ended = await addMember({
      principal: { type: 'USER', id: F },
      validUntil: '2026-12-01T00:00:00.000Z',
    });
    expect(ended.body.error?.fieldErrors).toMatchObject([
      { path: 'payload.validUntil', code: 'CUSTOM:IN_THE_PAST' },
    ]);
    const missing = await addMember({
      mappingKey: 'no-such-mapping',
      principal: { type: 'USER', id: F },
    });
    expect(missing.body.error?.code).toBe('NOT_FOUND');
    expect(await activeMembers(F)).toEqual([]);
  });

  it('flags an administrator adding themselves to a mapping that binds decisions (S03-DR-059)', async () => {
    ok(await create({ key: 'line-crew', name: 'Line crew', purpose: 'TASK' }));
    ok(await addMember({ principal: { type: 'USER', id: ADMIN } }));
    ok(await addMember({ mappingKey: 'line-crew', principal: { type: 'USER', id: ADMIN } }));
    ok(await addMember({ principal: { type: 'USER', id: F } }));
    expect(
      (await adminAudits('iam.roleMapping.memberAdded')).map((a) => [
        a.payload['mappingKey'],
        a.payload['selfGrantOfControlledMapping'],
      ]),
    ).toEqual([
      [FINANCE, true],
      ['line-crew', false],
      [FINANCE, false],
    ]);
  });

  it('removes a member named in expected, once, and never a role assignment', async () => {
    const memberId = String(
      ok(await addMember({ principal: { type: 'USER', id: F } }))['roleMemberId'],
    );
    const versions = await versionNo();
    const removed = await removeMember(memberId);
    expect(removed.body).toMatchObject({
      ok: true,
      result: { roleMemberId: memberId },
      revisions: { [`role_member:${memberId}`]: 2 },
    });
    expect(await versionNo()).toBe(versions + 1);
    expect((await versionsSinceClaim()).at(-1)?.caused_by_command).toBe('removeRoleMappingMember');
    expect((await events('RoleAssignmentChanged')).at(-1)?.data).toMatchObject({
      targetKind: 'ROLE_MAPPING',
      targetKey: FINANCE,
      roleMemberId: memberId,
      change: 'REVOKED',
    });
    expect((await adminAudits('iam.roleMapping.memberRemoved')).map((a) => a.payload)).toEqual([
      expect.objectContaining({ roleMemberId: memberId, reason: 'Left finance' }),
    ]);
    expect(await activeMembers(F)).toEqual([]);
    expect((await removeMember(memberId, 2)).body.error?.code).toBe('PRECONDITION_FAILED');

    // The administrator's ORG_ADMIN assignment is not a mapping member, nor the reverse.
    expect((await removeMember(adminMemberId)).body.error?.code).toBe('NOT_FOUND');
    const other = String(
      ok(await addMember({ principal: { type: 'USER', id: U } }))['roleMemberId'],
    );
    const viaRoles = await api.command(
      admin,
      'revokeRoleAssignment',
      { roleMemberId: other, reason: 'x' },
      { expected: [{ aggregate: 'role_member', id: other, revision: 1 }] },
    );
    expect(viaRoles.body.error?.code).toBe('NOT_FOUND');
    expect(await activeMembers(U)).toHaveLength(1);
  });

  it('refuses callers without roles.manage', async () => {
    expect(
      (await addMember({ principal: { type: 'USER', id: U } }, user(U))).body.error?.code,
    ).toBe('FORBIDDEN');
    expect(await activeMembers(U)).toEqual([]);
  });
});

describe('listRoleMappings and getRoleMapping (T03-017)', () => {
  it('list mappings by key with live member counts, archived ones on request', async () => {
    const financeId = await financeApprovers();
    ok(await create({ key: 'auditors', name: 'Auditors', purpose: 'TASK' }));
    ok(await create({ key: 'line-crew', name: 'Line crew', purpose: 'TASK' }));
    ok(await addMember({ principal: { type: 'USER', id: F } }));
    ok(await addMember({ principal: { type: 'GROUP', id: G }, memberDecisionGrant: true }));
    const crew = await sql<{ id: string }>(
      `SELECT id FROM public.role_mappings WHERE tenant_id = $1 AND key = 'line-crew'`,
      [tenantId],
    );
    ok(await archive(String(crew[0]?.id), 1, 'line-crew'));

    const listed = await api.query(admin, 'listRoleMappings', {});
    const items = (listed.body.result?.['items'] ?? []) as Record<string, unknown>[];
    expect(items.map((m) => m['key'])).toEqual(['auditors', FINANCE]);
    expect(items[1]).toMatchObject({
      id: financeId,
      name: 'Finance approvers',
      purpose: 'APPROVAL',
      requiredPermissions: ['approval.decide'],
      status: 'ACTIVE',
      controlled: true,
      activeMemberCount: 2,
      createdBy: `user:${ADMIN}`,
      revision: 1,
    });
    expect(items[0]).toMatchObject({ controlled: false, activeMemberCount: 0 });
    const all = await api.query(admin, 'listRoleMappings', { includeArchived: true });
    expect(
      ((all.body.result?.['items'] ?? []) as Record<string, unknown>[]).map((m) => [
        m['key'],
        m['status'],
      ]),
    ).toEqual([
      ['auditors', 'ACTIVE'],
      [FINANCE, 'ACTIVE'],
      ['line-crew', 'ARCHIVED'],
    ]);
  });

  it('show one mapping with its members, removed ones on request', async () => {
    await financeApprovers();
    const fId = String(ok(await addMember({ principal: { type: 'USER', id: F } }))['roleMemberId']);
    const gId = String(
      ok(await addMember({ principal: { type: 'GROUP', id: G }, memberDecisionGrant: true }))[
        'roleMemberId'
      ],
    );
    await sql(
      `UPDATE public.tenant_users SET display_name_cache = 'Fiona Finance'
        WHERE tenant_id = $1 AND account_id = $2`,
      [tenantId, F],
    );
    ok(await removeMember(gId));

    const got = await api.query(admin, 'getRoleMapping', { mappingKey: FINANCE });
    expect(got.body.result).toMatchObject({
      key: FINANCE,
      activeMemberCount: 1,
      membersTruncated: false,
      members: [
        {
          id: fId,
          principal: { type: 'USER', id: F },
          displayName: 'Fiona Finance',
          memberDecisionGrant: false,
          status: 'ACTIVE',
          effective: true,
          grantedBy: `user:${ADMIN}`,
          revision: 1,
        },
      ],
    });
    const history = await api.query(admin, 'getRoleMapping', {
      mappingKey: FINANCE,
      includeRemovedMembers: true,
    });
    expect(
      ((history.body.result?.['members'] ?? []) as Record<string, unknown>[]).map((m) => [
        m['id'],
        m['status'],
        m['revision'],
      ]),
    ).toEqual(
      // Members come back in ID order; IDs minted in the same millisecond need not follow grant
      // order, so the expectation is sorted the same way.
      [
        [fId, 'ACTIVE', 1],
        [gId, 'REVOKED', 2],
      ].sort(([a], [b]) => (String(a) < String(b) ? -1 : 1)),
    );
    expect(
      (await api.query(admin, 'getRoleMapping', { mappingKey: 'no-such-mapping' })).body.error
        ?.code,
    ).toBe('NOT_FOUND');
  });

  it('answer only callers with roles.manage', async () => {
    await financeApprovers();
    for (const [name, params] of [
      ['listRoleMappings', {}],
      ['getRoleMapping', { mappingKey: FINANCE }],
    ] as const) {
      expect((await api.query(user(U), name, params)).body.error?.code).toBe('FORBIDDEN');
    }
  });
});
