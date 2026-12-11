import { createTestDatabase } from '@procedureos/kernel/testing';
import type { TestDatabase } from '@procedureos/kernel/testing';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';

/**
 * T03-005: the IAM tables (0007) and authorization policy versions (0008). References are
 * composite per tenant (S03-DR-012), policy versions are insert-only for pos_app, and the tenant's
 * policy pointer names a version of the same tenant with the same number (S03-DR-047).
 */
const ADMIN = 'user:557058:admin';
const GRANT = JSON.stringify([{ key: 'procedure.read', constraint: 'ANY' }]);

let tdb: TestDatabase;
let counter = 0;

function nextId(
  prefix: 'tnt' | 'ins' | 'rol' | 'rmp' | 'rmb' | 'sod' | 'dlg' | 'apv' | 'cor',
): string {
  counter += 1;
  return `${prefix}_01JF${String(counter).padStart(22, '0')}`;
}

async function provisionTenant(cloudId: string): Promise<string> {
  const [row] = await tdb.postgres.sql<{ tenant_id: string }>(
    `SELECT tenant_id FROM tenancy.provision_tenant($1, $2, 'development', 'aws:us-west-2', NULL,
       $3, $4, $5, 'JIRA', 'ari:cloud:ecosystem::app/pos', 'env-1', '1.0.0', NULL,
       'FIRST_INVOCATION')`,
    [
      nextId('tnt'),
      cloudId,
      nextId('ins'),
      `installation-${cloudId}`,
      `ari:cloud:jira::site/${cloudId}`,
    ],
    'pos_app',
  );
  if (row === undefined) throw new Error('provision_tenant returned no row');
  return row.tenant_id;
}

/** A SQL literal for the test's own values; multi-statement scripts cannot take parameters. */
function lit(value: unknown): string {
  if (value === null) return 'NULL';
  if (typeof value === 'number' || typeof value === 'boolean') return String(value);
  if (value instanceof Date) return lit(value.toISOString());
  if (typeof value === 'string') return `'${value.replaceAll("'", "''")}'`;
  throw new TypeError('unsupported literal');
}

/** Runs SQL as pos_app bound to the tenant, in one implicit transaction. */
function asTenant(tenantId: string, text: string) {
  return tdb.postgres.sql(`SET app.tenant_id = ${lit(tenantId)}; ${text}`, [], 'pos_app');
}

/** An INSERT of `row` with literal values, for {@link asTenant}. */
function insertSql(table: string, row: Readonly<Record<string, unknown>>): string {
  return `INSERT INTO public.${table} (${Object.keys(row).join(', ')})
    VALUES (${Object.values(row).map(lit).join(', ')})`;
}

/** Inserts as the superuser (bypasses RLS; constraints still apply). */
function insert(table: string, row: Readonly<Record<string, unknown>>) {
  const columns = Object.keys(row);
  return tdb.postgres.sql(
    `INSERT INTO public.${table} (${columns.join(', ')})
     VALUES (${columns.map((_, i) => `$${String(i + 1)}`).join(', ')})`,
    Object.values(row),
  );
}

const role = (tenantId: string, overrides: Record<string, unknown> = {}) => ({
  id: nextId('rol'),
  tenant_id: tenantId,
  key: 'CUSTOM_ROLE',
  name: 'Custom role',
  kind: 'CUSTOM',
  permissions: GRANT,
  created_by: ADMIN,
  ...overrides,
});

const member = (tenantId: string, overrides: Record<string, unknown> = {}) => ({
  id: nextId('rmb'),
  tenant_id: tenantId,
  principal_type: 'USER',
  principal_id: '557058:user-1',
  granted_by: ADMIN,
  granted_at: new Date(),
  ...overrides,
});

const delegation = (tenantId: string, from: Date, until: Date) => ({
  id: nextId('dlg'),
  tenant_id: tenantId,
  delegator_account_id: '557058:user-1',
  delegate_account_id: '557058:user-2',
  permissions: ['approval.decide'],
  resource_scope: JSON.stringify({ kind: 'TENANT' }),
  valid_from: from,
  valid_until: until,
  reason: 'Leave cover',
  created_by: ADMIN,
});

const version = (tenantId: string, versionNo: number) => ({
  id: nextId('apv'),
  tenant_id: tenantId,
  version_no: versionNo,
  content_hash: `sha256:${'a'.repeat(64)}`,
  content: JSON.stringify({ schemaVersion: '1' }),
  cause: 'TENANT_PROVISIONED',
  caused_by_command: 'provisionTenant',
  correlation_id: nextId('cor'),
  created_by: 'app:LIFECYCLE',
});

let tenantA: string;
let tenantB: string;

beforeAll(async () => {
  tdb = await createTestDatabase();
});

afterAll(async () => {
  await tdb.stop();
});

beforeEach(async () => {
  await tdb.reset();
  tenantA = await provisionTenant('cloud-a');
  tenantB = await provisionTenant('cloud-b');
});

describe('composite references', () => {
  it("refuses a member that references another tenant's role at the foreign key", async () => {
    const roleOfB = role(tenantB);
    await insert('roles', roleOfB);
    const row = member(tenantA, { role_id: roleOfB.id });
    await expect(asTenant(tenantA, insertSql('role_members', row))).rejects.toMatchObject({
      code: '23503',
      constraint: 'role_members_role_fk',
    });
  });

  it('accepts a member of its own tenant role through pos_app', async () => {
    const roleOfA = role(tenantA);
    await insert('roles', roleOfA);
    const row = member(tenantA, { role_id: roleOfA.id });
    await asTenant(tenantA, insertSql('role_members', row));
    expect(await asTenant(tenantA, 'SELECT id FROM public.role_members')).toEqual([{ id: row.id }]);
    expect(await asTenant(tenantB, 'SELECT id FROM public.role_members')).toEqual([]);
  });
});

describe('role_members', () => {
  let roleId: string;
  let mappingId: string;

  beforeEach(async () => {
    const r = role(tenantA);
    await insert('roles', r);
    roleId = r.id;
    mappingId = nextId('rmp');
    await insert('role_mappings', {
      id: mappingId,
      tenant_id: tenantA,
      key: 'quality-approvers',
      name: 'Quality approvers',
      required_permissions: ['approval.decide'],
      created_by: ADMIN,
    });
  });

  it('targets exactly one of a role and a role mapping', async () => {
    await expect(insert('role_members', member(tenantA))).rejects.toMatchObject({
      code: '23514',
      constraint: 'role_members_target_ck',
    });
    await expect(
      insert('role_members', member(tenantA, { role_id: roleId, role_mapping_id: mappingId })),
    ).rejects.toMatchObject({ code: '23514', constraint: 'role_members_target_ck' });
  });

  it('grants member decisions only to a group in a role mapping', async () => {
    const userGrant = member(tenantA, { role_mapping_id: mappingId, member_decision_grant: true });
    await expect(insert('role_members', userGrant)).rejects.toMatchObject({
      constraint: 'role_members_decision_grant_ck',
    });
    const roleGrant = member(tenantA, {
      role_id: roleId,
      principal_type: 'GROUP',
      principal_id: 'group-1',
      member_decision_grant: true,
    });
    await expect(insert('role_members', roleGrant)).rejects.toMatchObject({
      constraint: 'role_members_decision_grant_ck',
    });
    await insert(
      'role_members',
      member(tenantA, {
        role_mapping_id: mappingId,
        principal_type: 'GROUP',
        principal_id: 'group-1',
        member_decision_grant: true,
      }),
    );
  });

  it('requires a scope id exactly when the scope is not the tenant', async () => {
    await expect(
      insert('role_members', member(tenantA, { role_id: roleId, scope_kind: 'PROCEDURE' })),
    ).rejects.toMatchObject({ constraint: 'role_members_scope_ck' });
    await expect(
      insert(
        'role_members',
        member(tenantA, { role_id: roleId, scope_id: 'prc_01JF0000000000000000000001' }),
      ),
    ).rejects.toMatchObject({ constraint: 'role_members_scope_ck' });
    await insert(
      'role_members',
      member(tenantA, {
        role_id: roleId,
        scope_kind: 'PROCEDURE',
        scope_id: 'prc_01JF0000000000000000000001',
      }),
    );
  });

  it('keeps one active membership per target, principal and scope', async () => {
    const first = member(tenantA, { role_id: roleId });
    await insert('role_members', first);
    await expect(
      insert('role_members', member(tenantA, { role_id: roleId })),
    ).rejects.toMatchObject({
      code: '23505',
    });

    await asTenant(
      tenantA,
      `UPDATE public.role_members SET status = 'REVOKED', revoked_by = ${lit(ADMIN)},
         revoked_at = now(), revision = revision + 1 WHERE id = ${lit(first.id)}`,
    );
    await insert('role_members', member(tenantA, { role_id: roleId }));
  });

  it('never lets pos_app retarget or delete a membership', async () => {
    const row = member(tenantA, { role_id: roleId });
    await insert('role_members', row);
    await expect(
      asTenant(tenantA, `UPDATE public.role_members SET principal_id = 'someone-else'`),
    ).rejects.toMatchObject({ code: '42501' });
    await expect(asTenant(tenantA, 'DELETE FROM public.role_members')).rejects.toMatchObject({
      code: '42501',
    });
  });
});

describe('roles', () => {
  it('ties template roles to the template keys and a version', async () => {
    await insert(
      'roles',
      role(tenantA, { key: 'ORG_ADMIN', kind: 'TEMPLATE', template_version: 1 }),
    );
    await expect(
      insert('roles', role(tenantA, { key: 'MADE_UP', kind: 'TEMPLATE', template_version: 1 })),
    ).rejects.toMatchObject({ constraint: 'roles_template_ck' });
    await expect(
      insert('roles', role(tenantA, { key: 'AUDITOR', kind: 'TEMPLATE' })),
    ).rejects.toMatchObject({ constraint: 'roles_template_ck' });
    await expect(insert('roles', role(tenantA, { key: 'ORG_ADMIN' }))).rejects.toMatchObject({
      code: '23505',
    });
  });

  it.each([
    ['an empty list', []],
    ['an unknown constraint', [{ key: 'procedure.read', constraint: 'ALWAYS' }]],
    ['an extra field', [{ key: 'procedure.read', constraint: 'ANY', note: 'x' }]],
    ['a malformed key', [{ key: 'Procedure Read', constraint: 'ANY' }]],
    ['a missing constraint', [{ key: 'procedure.read' }]],
    ['an object', { key: 'procedure.read', constraint: 'ANY' }],
  ])('rejects permissions with %s', async (_label, permissions) => {
    await expect(
      insert('roles', role(tenantA, { permissions: JSON.stringify(permissions) })),
    ).rejects.toMatchObject({ constraint: 'roles_permissions_ck' });
  });
});

describe('sod_policies', () => {
  it('locks only tenant-wide rules and needs a procedure for procedure scope', async () => {
    const base = { tenant_id: tenantA, rule_key: 'AUTHOR_SELF_PUBLISH' };
    await insert('sod_policies', { ...base, id: nextId('sod'), locked: true });
    await expect(
      insert('sod_policies', {
        ...base,
        id: nextId('sod'),
        scope_kind: 'PROCEDURE',
        scope_id: 'prc_01JF0000000000000000000001',
        locked: true,
      }),
    ).rejects.toMatchObject({ constraint: 'sod_policies_locked_ck' });
    await expect(
      insert('sod_policies', { ...base, id: nextId('sod'), scope_kind: 'PROCEDURE' }),
    ).rejects.toMatchObject({ constraint: 'sod_policies_scope_ck' });
    await expect(insert('sod_policies', { ...base, id: nextId('sod') })).rejects.toMatchObject({
      code: '23505',
    });
  });
});

describe('delegations', () => {
  const from = new Date('2026-03-01T00:00:00.000Z');
  const days = (n: number) => new Date(from.getTime() + n * 86_400_000);

  it('allows exactly 90 days and no more', async () => {
    await insert('delegations', delegation(tenantA, from, days(90)));
    await expect(
      insert('delegations', delegation(tenantA, from, new Date(days(90).getTime() + 1_000))),
    ).rejects.toMatchObject({ constraint: 'delegations_validity_ck' });
    await expect(insert('delegations', delegation(tenantA, from, from))).rejects.toMatchObject({
      constraint: 'delegations_validity_ck',
    });
  });

  it('refuses self-delegation and malformed scopes', async () => {
    await expect(
      insert('delegations', {
        ...delegation(tenantA, from, days(1)),
        delegate_account_id: '557058:user-1',
      }),
    ).rejects.toMatchObject({ constraint: 'delegations_self_ck' });
    for (const scope of [
      { kind: 'TENANT', ids: ['prc_1'] },
      { kind: 'PROCEDURE', ids: [] },
      { kind: 'ROLE_MAPPING', ids: ['quality'] },
      { kind: 'EVERYTHING' },
    ]) {
      await expect(
        insert('delegations', {
          ...delegation(tenantA, from, days(1)),
          resource_scope: JSON.stringify(scope),
        }),
      ).rejects.toMatchObject({ constraint: 'delegations_scope_ck' });
    }
    await insert('delegations', {
      ...delegation(tenantA, from, days(1)),
      resource_scope: JSON.stringify({ kind: 'ROLE_MAPPING', keys: ['quality-approvers'] }),
    });
  });
});

describe('authorization_policy_versions', () => {
  it('lets pos_app insert and read versions but never change them', async () => {
    await asTenant(tenantA, insertSql('authorization_policy_versions', version(tenantA, 1)));
    expect(
      await asTenant(tenantA, 'SELECT version_no FROM public.authorization_policy_versions'),
    ).toEqual([{ version_no: '1' }]);
    await expect(
      asTenant(tenantA, `UPDATE public.authorization_policy_versions SET cause = 'ROLE_CHANGED'`),
    ).rejects.toMatchObject({ code: '42501' });
    await expect(
      asTenant(tenantA, 'DELETE FROM public.authorization_policy_versions'),
    ).rejects.toMatchObject({ code: '42501' });
  });

  it('keeps version numbers unique per tenant and stores exactly one payload form', async () => {
    await insert('authorization_policy_versions', version(tenantA, 1));
    await insert('authorization_policy_versions', version(tenantB, 1));
    await expect(
      insert('authorization_policy_versions', version(tenantA, 1)),
    ).rejects.toMatchObject({
      code: '23505',
    });
    await expect(
      insert('authorization_policy_versions', { ...version(tenantA, 2), content: null }),
    ).rejects.toMatchObject({ constraint: 'authorization_policy_versions_payload_ck' });
    await expect(
      insert('authorization_policy_versions', {
        ...version(tenantA, 2),
        content_gzip: Buffer.from([0x1f, 0x8b]),
      }),
    ).rejects.toMatchObject({ constraint: 'authorization_policy_versions_payload_ck' });
  });

  it('points a tenant only at its own version with the matching number', async () => {
    const own = version(tenantA, 1);
    const other = version(tenantB, 1);
    await insert('authorization_policy_versions', own);
    await insert('authorization_policy_versions', other);
    const point = (id: string | null, no: number) =>
      asTenant(
        tenantA,
        `UPDATE public.tenants
            SET current_policy_version_id = ${lit(id)}, current_policy_version_no = ${lit(no)}`,
      );

    await expect(point(other.id, 1)).rejects.toMatchObject({
      code: '23503',
      constraint: 'tenants_policy_version_fk',
    });
    await expect(point(own.id, 2)).rejects.toMatchObject({
      constraint: 'tenants_policy_version_fk',
    });
    await expect(point(null, 1)).rejects.toMatchObject({
      constraint: 'tenants_policy_version_pair_ck',
    });
    await point(own.id, 1);
    expect(
      await asTenant(tenantA, 'SELECT current_policy_version_id AS id FROM public.tenants'),
    ).toEqual([{ id: own.id }]);
  });

  it('defers the pointer check to commit so a bump may update the tenant first', async () => {
    const v1 = version(tenantA, 1);
    await asTenant(
      tenantA,
      `UPDATE public.tenants
          SET current_policy_version_id = ${lit(v1.id)}, current_policy_version_no = 1;
       ${insertSql('authorization_policy_versions', v1)}`,
    );
    expect(
      await asTenant(tenantA, 'SELECT current_policy_version_no AS no FROM public.tenants'),
    ).toEqual([{ no: '1' }]);
  });
});
