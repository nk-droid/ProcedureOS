import { ROLE_TEMPLATE_KEYS } from '@procedureos/contracts';
import type { TenantId } from '@procedureos/contracts';
import { defineCommand } from '@procedureos/kernel';
import { createTestDatabase } from '@procedureos/kernel/testing';
import type { TestDatabase } from '@procedureos/kernel/testing';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { z } from 'zod';
import { startAdministrationApi } from './support/administration-api.js';
import type { AdministrationApi, Caller, ScriptedSite } from './support/administration-api.js';

/**
 * T03-013: role assignment commands and queries over HTTP, as `main-api.ts` composes them
 * (S03-AC-010, S03-AC-014; S03-DR-029, S03-DR-033, S03-DR-059). The first administrator comes
 * from the bootstrap claim (T03-016), as on a fresh site.
 */
const NOW = '2026-12-11T10:00:00.000Z';
const ADMIN = '557058:admin-0001';
const SECOND = '557058:second-0002';
const U = '557058:user-0003';
const STRANGER = '557058:unknown-0009';

/**
 * Probe with `saveProcedureDraft`'s permissions: `procedure.author` on a draft of the named
 * procedure, `procedure.read` to learn it exists. Its own name keeps it clear of the real command.
 */
const probeProcedureDraft = defineCommand({
  name: 'probeProcedureDraft',
  payload: z.strictObject({ procedureId: z.string().regex(/^prc_/) }),
  result: z.strictObject({ saved: z.boolean() }),
  permission: 'procedure.author',
  readPermission: 'procedure.read',
  resource: (_tx, { procedureId }, ctx) =>
    Promise.resolve({
      ref: { kind: 'PROCEDURE_DRAFT', id: 'drf_1' },
      facts: {
        kind: 'PROCEDURE_DRAFT',
        procedureId,
        draftId: 'drf_1',
        ownerAccountIds: [],
        authorAccountIds: [],
        loadedAt: ctx.receivedAt,
        loadedBy: 'test',
      },
    }),
  handler: () => Promise.resolve({ result: { saved: true }, revisions: {} }),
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
  api = await startAdministrationApi(tdb, { now: NOW, extraCommands: [probeProcedureDraft] });
});

afterAll(async () => {
  await api.stop();
  await tdb.stop();
});

/** A fresh site whose installing user, a site administrator, has claimed administration. */
beforeEach(async () => {
  site = api.site();
  for (const [accountId, name] of [
    [ADMIN, 'Ada Admin'],
    [SECOND, 'Sam Second'],
    [U, 'Uma User'],
  ] as const) {
    site.accounts.set(accountId, name);
  }
  site.admins.add(ADMIN);
  site.groups.set('grp-quality-0001', 'Quality team');
  site.groups.set('grp-empty-0002', 'Quality auditors (empty)');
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

/**
 * The directory admits accounts as the app, with identity metadata only, so its rows carry no
 * name until a profile refresh caches one: stand in for that refresh.
 */
const cacheName = (accountId: string, name: string) =>
  sql(
    `UPDATE public.tenant_users SET display_name_cache = $3
      WHERE tenant_id = $1 AND account_id = $2`,
    [tenantId, accountId, name],
  );

const assign = (payload: Record<string, unknown>, caller: Caller = admin) =>
  api.command(caller, 'assignRole', payload);

const revoke = (roleMemberId: string, revision = 1, caller: Caller = admin) =>
  api.command(
    caller,
    'revokeRoleAssignment',
    { roleMemberId, reason: 'No longer on the team' },
    { expected: [{ aggregate: 'role_member', id: roleMemberId, revision }] },
  );

const draft = (caller: Caller, procedureId = 'prc_00000000000000000000000001') =>
  api.command(caller, 'probeProcedureDraft', { procedureId });

const versionNo = async () => {
  const [row] = await sql<{ n: string }>(
    'SELECT current_policy_version_no::text AS n FROM public.tenants WHERE id = $1',
    [tenantId],
  );
  return Number(row?.n);
};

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

const activeMembers = (principalId: string) =>
  sql<{ id: string; key: string }>(
    `SELECT m.id, r.key FROM public.role_members m JOIN public.roles r ON r.id = m.role_id
      WHERE m.tenant_id = $1 AND m.principal_id = $2 AND m.status = 'ACTIVE' ORDER BY m.id`,
    [tenantId, principalId],
  );

describe('S03-AC-010: assignment and revocation reach the next check', () => {
  it('lets U author after PROCEDURE_AUTHOR is assigned, and not after it is revoked', async () => {
    // Without roles U may not even learn the draft exists.
    expect((await draft(user(U))).body.error?.code).toBe('NOT_FOUND');
    const before = await versionNo();

    const assigned = await assign({
      roleKey: 'PROCEDURE_AUTHOR',
      principal: { type: 'USER', id: U },
    });
    expect(assigned.status).toBe(200);
    expect(assigned.body).toMatchObject({
      ok: true,
      result: {
        roleMemberId: expect.stringMatching(/^rmb_/) as string,
        policyVersionId: expect.stringMatching(/^apv_/) as string,
        created: true,
      },
    });
    const roleMemberId = String(assigned.body.result?.['roleMemberId']);
    expect(assigned.body.revisions).toEqual({ [`role_member:${roleMemberId}`]: 1 });
    expect(await versionNo()).toBe(before + 1);
    expect(await events('RoleAssignmentChanged')).toContainEqual({
      data: {
        targetKind: 'ROLE',
        targetKey: 'PROCEDURE_AUTHOR',
        roleMemberId,
        principal: { type: 'USER', id: U },
        change: 'GRANTED',
        policyVersionId: assigned.body.result?.['policyVersionId'],
      },
    });
    expect((await adminAudits('iam.role.assigned')).map((a) => a.payload)).toEqual([
      expect.objectContaining({
        roleMemberId,
        roleKey: 'PROCEDURE_AUTHOR',
        scope: { kind: 'TENANT' },
        validUntil: null,
        selfGrantOfControlledRole: false,
      }),
    ]);

    api.expirePolicyCache();
    expect((await draft(user(U))).body).toMatchObject({ ok: true, result: { saved: true } });

    const revoked = await revoke(roleMemberId);
    expect(revoked.body).toMatchObject({
      ok: true,
      revisions: { [`role_member:${roleMemberId}`]: 2 },
    });
    expect(await versionNo()).toBe(before + 2);
    const [row] = await sql<{ status: string; revoked_by: string; revocation_reason: string }>(
      'SELECT status, revoked_by, revocation_reason FROM public.role_members WHERE id = $1',
      [roleMemberId],
    );
    expect(row).toEqual({
      status: 'REVOKED',
      revoked_by: `user:${ADMIN}`,
      revocation_reason: 'No longer on the team',
    });
    expect((await events('RoleAssignmentChanged')).at(-1)?.data).toMatchObject({
      roleMemberId,
      change: 'REVOKED',
    });
    expect(await adminAudits('iam.role.revoked')).toHaveLength(1);

    api.expirePolicyCache();
    // U lost `procedure.read` with the role: the draft is concealed again.
    expect((await draft(user(U))).body.error?.code).toBe('NOT_FOUND');
  });

  it('scopes a PROCEDURE assignment to that procedure (S03-DR-033)', async () => {
    const mine = 'prc_00000000000000000000000001';
    const other = 'prc_00000000000000000000000002';
    const assigned = await assign({
      roleKey: 'PROCEDURE_AUTHOR',
      principal: { type: 'USER', id: U },
      scope: { kind: 'PROCEDURE', id: mine },
    });
    expect(assigned.body.ok).toBe(true);
    api.expirePolicyCache();
    expect((await draft(user(U), mine)).body.ok).toBe(true);
    expect((await draft(user(U), other)).body.error?.code).toBe('NOT_FOUND');
  });

  it('refuses callers without roles.manage, and leaves the policy as it was', async () => {
    const before = await versionNo();
    const refused = await assign(
      { roleKey: 'ORG_ADMIN', principal: { type: 'USER', id: U } },
      user(SECOND),
    );
    expect(refused.body.error?.code).toBe('FORBIDDEN');
    expect(await activeMembers(U)).toEqual([]);
    expect(await versionNo()).toBe(before);
  });
});

describe('assignRole edge cases (T03-013)', () => {
  it('returns the existing assignment for a duplicate, without a new version or event', async () => {
    const payload = { roleKey: 'APPROVER', principal: { type: 'USER', id: U } };
    const first = await assign(payload);
    const versions = await versionNo();
    const second = await assign(payload);
    expect(second.body).toMatchObject({
      ok: true,
      result: {
        roleMemberId: first.body.result?.['roleMemberId'],
        policyVersionId: first.body.result?.['policyVersionId'],
        created: false,
      },
      revisions: {},
    });
    expect(await activeMembers(U)).toHaveLength(1);
    expect(await versionNo()).toBe(versions);
    expect(await events('RoleAssignmentChanged')).toHaveLength(2); // the claim and the first
  });

  it('refuses a validity that has ended or is empty', async () => {
    const principal = { type: 'USER', id: U };
    const ended = await assign({
      roleKey: 'APPROVER',
      principal,
      validUntil: '2026-12-01T00:00:00.000Z',
    });
    expect(ended.status).toBe(400);
    expect(ended.body.error).toMatchObject({
      code: 'VALIDATION_FAILED',
      fieldErrors: [{ path: 'payload.validUntil', code: 'CUSTOM:IN_THE_PAST' }],
    });
    const empty = await assign({
      roleKey: 'APPROVER',
      principal,
      validFrom: '2027-02-01T00:00:00.000Z',
      validUntil: '2027-01-01T00:00:00.000Z',
    });
    expect(empty.body.error).toMatchObject({
      code: 'VALIDATION_FAILED',
      fieldErrors: [{ path: 'payload.validUntil', code: 'CUSTOM:NOT_AFTER_VALID_FROM' }],
    });
    expect(await activeMembers(U)).toEqual([]);
  });

  it('adds an unmet user from Atlassian, and refuses one Atlassian does not know', async () => {
    const known = await assign({ roleKey: 'PARTICIPANT', principal: { type: 'USER', id: U } });
    expect(known.body.ok).toBe(true);
    expect(
      await sql(
        'SELECT account_type, status FROM public.tenant_users WHERE tenant_id = $1 AND account_id = $2',
        [tenantId, U],
      ),
    ).toEqual([{ account_type: 'atlassian', status: 'ACTIVE' }]);

    const unknown = await assign({
      roleKey: 'PARTICIPANT',
      principal: { type: 'USER', id: STRANGER },
    });
    expect(unknown.body.error).toMatchObject({
      code: 'VALIDATION_FAILED',
      fieldErrors: [{ path: 'payload.principal.id', code: 'CUSTOM:UNKNOWN_ACCOUNT' }],
    });
  });

  it('assigns a group with no resolvable members', async () => {
    const assigned = await assign({
      roleKey: 'APPROVER',
      principal: { type: 'GROUP', id: 'grp-nobody-0003' },
    });
    expect(assigned.body).toMatchObject({ ok: true, result: { created: true } });
    expect(await activeMembers('grp-nobody-0003')).toEqual([
      { id: assigned.body.result?.['roleMemberId'], key: 'APPROVER' },
    ]);
  });

  it('answers NOT_FOUND for a role key the tenant does not have', async () => {
    const missing = await assign({ roleKey: 'NO_SUCH_ROLE', principal: { type: 'USER', id: U } });
    expect(missing.body.error?.code).toBe('NOT_FOUND');
  });

  it('flags an administrator granting themselves a controlled role (S03-DR-059, R1)', async () => {
    // APPROVER carries `approval.decide`, a CONTROLLED permission; the rule is DISABLED in R1.
    const self = await assign({ roleKey: 'APPROVER', principal: { type: 'USER', id: ADMIN } });
    expect(self.body.ok).toBe(true);
    const other = await assign({ roleKey: 'APPROVER', principal: { type: 'USER', id: U } });
    expect(other.body.ok).toBe(true);
    expect(
      (await adminAudits('iam.role.assigned')).map((a) => a.payload['selfGrantOfControlledRole']),
    ).toEqual([true, false]);
  });
});

describe('S03-AC-014 and S03-DR-029: the last administrator', () => {
  it('refuses to revoke the only ORG_ADMIN, even their own', async () => {
    const before = await versionNo();
    const refused = await revoke(adminMemberId);
    expect(refused.status).toBe(412);
    expect(refused.body.error).toMatchObject({
      code: 'PRECONDITION_FAILED',
      messageKey: 'pos.iam.lastAdmin',
    });
    expect(await activeMembers(ADMIN)).toEqual([{ id: adminMemberId, key: 'ORG_ADMIN' }]);
    expect(await versionNo()).toBe(before);
  });

  it('counts users only: a group holding ORG_ADMIN does not lift the guard', async () => {
    expect(
      (await assign({ roleKey: 'ORG_ADMIN', principal: { type: 'GROUP', id: 'grp-quality-0001' } }))
        .body.ok,
    ).toBe(true);
    expect((await revoke(adminMemberId)).body.error?.messageKey).toBe('pos.iam.lastAdmin');
  });

  it('counts active users only: an inactive second administrator does not lift it', async () => {
    const second = await assign({ roleKey: 'ORG_ADMIN', principal: { type: 'USER', id: SECOND } });
    expect(second.body.ok).toBe(true);
    await sql(
      `UPDATE public.tenant_users SET status = 'INACTIVE' WHERE tenant_id = $1 AND account_id = $2`,
      [tenantId, SECOND],
    );
    expect((await revoke(adminMemberId)).body.error?.messageKey).toBe('pos.iam.lastAdmin');
  });

  it('lets an administrator go once another active one remains', async () => {
    const second = await assign({ roleKey: 'ORG_ADMIN', principal: { type: 'USER', id: SECOND } });
    expect(second.body.ok).toBe(true);
    api.expirePolicyCache();
    expect((await revoke(adminMemberId)).body.ok).toBe(true);
    // The second administrator is now the last one.
    const secondId = String(second.body.result?.['roleMemberId']);
    api.expirePolicyCache();
    const last = await revoke(secondId, 1, { site, accountId: SECOND });
    expect(last.body.error?.messageKey).toBe('pos.iam.lastAdmin');
  });

  it('needs the assignment named in expected, at its revision', async () => {
    const assigned = await assign({ roleKey: 'APPROVER', principal: { type: 'USER', id: U } });
    const id = String(assigned.body.result?.['roleMemberId']);
    const stale = await revoke(id, 7);
    expect(stale.body.error?.code).toBe('CONFLICT_STALE_REVISION');
    const unnamed = await api.command(admin, 'revokeRoleAssignment', {
      roleMemberId: id,
      reason: 'x',
    });
    expect(unnamed.body.error?.code).toBe('VALIDATION_FAILED');
    expect(await activeMembers(U)).toHaveLength(1);
  });
});

describe('role and directory queries (T03-013)', () => {
  it('lists the roles with grants, control and live assignment counts', async () => {
    const listed = await api.query(admin, 'listRoles', {});
    const items = (listed.body.result?.['items'] ?? []) as {
      key: string;
      controlled: boolean;
      activeAssignmentCount: number;
    }[];
    expect(items.map((r) => r.key)).toEqual([...ROLE_TEMPLATE_KEYS].sort());
    expect(items.find((r) => r.key === 'ORG_ADMIN')).toMatchObject({
      controlled: false,
      activeAssignmentCount: 1,
    });
    expect(items.find((r) => r.key === 'APPROVER')?.controlled).toBe(true);

    const role = await api.query(admin, 'getRole', { roleKey: 'PROCEDURE_AUTHOR' });
    expect(role.body.result).toMatchObject({
      key: 'PROCEDURE_AUTHOR',
      kind: 'TEMPLATE',
      status: 'ACTIVE',
      activeAssignmentCount: 0,
    });
    expect((await api.query(admin, 'getRole', { roleKey: 'NO_SUCH_ROLE' })).body.error?.code).toBe(
      'NOT_FOUND',
    );
  });

  it('lists assignments by role or principal, revoked ones on request', async () => {
    const assigned = await assign({ roleKey: 'APPROVER', principal: { type: 'USER', id: U } });
    const id = String(assigned.body.result?.['roleMemberId']);
    await revoke(id);
    await assign({ roleKey: 'PARTICIPANT', principal: { type: 'USER', id: U } });
    await cacheName(U, 'Uma User');

    const ofU = await api.query(admin, 'listRoleAssignments', {
      principal: { type: 'USER', id: U },
    });
    expect(
      ((ofU.body.result?.['items'] ?? []) as { roleKey: string }[]).map((a) => a.roleKey),
    ).toEqual(['PARTICIPANT']);
    const withRevoked = await api.query(admin, 'listRoleAssignments', {
      principal: { type: 'USER', id: U },
      includeRevoked: true,
    });
    // Listed by id; both were granted in the same millisecond, so compare in role order.
    const byRole = [...((withRevoked.body.result?.['items'] ?? []) as { roleKey: string }[])].sort(
      (a, b) => a.roleKey.localeCompare(b.roleKey),
    );
    expect(byRole).toEqual([
      expect.objectContaining({
        id,
        roleKey: 'APPROVER',
        status: 'REVOKED',
        effective: false,
        displayName: 'Uma User',
        revokedBy: `user:${ADMIN}`,
      }),
      expect.objectContaining({ roleKey: 'PARTICIPANT', status: 'ACTIVE', effective: true }),
    ]);
    const admins = await api.query(admin, 'listRoleAssignments', { roleKey: 'ORG_ADMIN' });
    expect(admins.body.result?.['items']).toEqual([
      expect.objectContaining({ id: adminMemberId, principal: { type: 'USER', id: ADMIN } }),
    ]);
  });

  it('lists the directory and searches it with Atlassian, as the caller', async () => {
    await assign({ roleKey: 'PARTICIPANT', principal: { type: 'USER', id: U } });
    await cacheName(U, 'Uma User');
    const users = await api.query(admin, 'listTenantUsers', {});
    expect(
      ((users.body.result?.['items'] ?? []) as { accountId: string }[]).map((u) => u.accountId),
    ).toEqual([ADMIN, U]);

    api.calls.length = 0;
    const found = await api.query(admin, 'searchPrincipals', { query: 'quality' });
    expect(found.body.result).toEqual({
      users: [],
      groups: [
        { groupId: 'grp-quality-0001', displayName: 'Quality team' },
        { groupId: 'grp-empty-0002', displayName: 'Quality auditors (empty)' },
      ],
      atlassian: 'OK',
    });
    expect(api.calls.map((c) => [c.path, c.as])).toEqual([['/rest/api/3/groups/picker', 'USER']]);

    const byName = await api.query(admin, 'searchPrincipals', { query: 'uma' });
    expect(byName.body.result?.['users']).toEqual([
      {
        accountId: U,
        displayName: 'Uma User',
        accountType: 'atlassian',
        active: true,
        source: 'DIRECTORY',
      },
    ]);
    const byId = await api.query(admin, 'searchPrincipals', { query: SECOND });
    expect(byId.body.result?.['users']).toEqual([
      {
        accountId: SECOND,
        displayName: 'Sam Second',
        accountType: 'atlassian',
        active: true,
        source: 'ATLASSIAN',
      },
    ]);

    site.down = true;
    const down = await api.query(admin, 'searchPrincipals', { query: 'uma' });
    expect(down.body.result).toMatchObject({ groups: [], atlassian: 'UNAVAILABLE' });
    expect((down.body.result?.['users'] as unknown[]).length).toBe(1);
  });

  it('answers only callers with roles.manage', async () => {
    for (const [name, params] of [
      ['listRoles', {}],
      ['listRoleAssignments', {}],
      ['listTenantUsers', {}],
      ['searchPrincipals', { query: 'quality' }],
    ] as const) {
      expect((await api.query(user(U), name, params)).body.error?.code).toBe('FORBIDDEN');
    }
  });
});
