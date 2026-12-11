import type { Instant, TenantId, Tx } from '@procedureos/contracts';
import { moduleDb } from '@procedureos/kernel';
import type { IamTables, StoredPermissionGrant } from './schema.js';

/*
 * Roles, role assignments and the directory as the T03-013 commands and queries read and write
 * them (`roles`, `role_members` of roles, `tenant_users`). Every statement names the tenant: RLS
 * repeats the predicate, it does not replace it (S02-DR-054). The app layer validates values.
 */

const db = (tx: Tx) => moduleDb<IamTables>(tx);

/** A `roles` row as stored. */
export type StoredRole = {
  readonly id: string;
  readonly key: string;
  readonly name: string;
  readonly description: string;
  readonly kind: 'TEMPLATE' | 'CUSTOM';
  readonly templateVersion: number | null;
  readonly status: 'ACTIVE' | 'ARCHIVED';
  readonly permissions: readonly StoredPermissionGrant[];
  readonly revision: number;
};

const ROLE_COLUMNS = [
  'id',
  'key',
  'name',
  'description',
  'kind',
  'template_version',
  'status',
  'permissions',
  'revision',
] as const;

function roleOf(row: {
  id: string;
  key: string;
  name: string;
  description: string;
  kind: 'TEMPLATE' | 'CUSTOM';
  template_version: number | null;
  status: 'ACTIVE' | 'ARCHIVED';
  permissions: StoredPermissionGrant[];
  revision: string;
}): StoredRole {
  return {
    id: row.id,
    key: row.key,
    name: row.name,
    description: row.description,
    kind: row.kind,
    templateVersion: row.template_version,
    status: row.status,
    permissions: row.permissions,
    revision: Number(row.revision),
  };
}

/** The tenant's roles by key; archived ones only when asked for. */
export async function readRoles(
  tx: Tx,
  tenantId: TenantId,
  options: { readonly includeArchived: boolean },
): Promise<StoredRole[]> {
  let query = db(tx).selectFrom('roles').select(ROLE_COLUMNS).where('tenant_id', '=', tenantId);
  if (!options.includeArchived) query = query.where('status', '=', 'ACTIVE');
  const rows = await query.orderBy('key').execute();
  return rows.map(roleOf);
}

export async function readRoleByKey(
  tx: Tx,
  tenantId: TenantId,
  key: string,
): Promise<StoredRole | null> {
  const row = await db(tx)
    .selectFrom('roles')
    .select(ROLE_COLUMNS)
    .where('tenant_id', '=', tenantId)
    .where('key', '=', key)
    .executeTakeFirst();
  return row === undefined ? null : roleOf(row);
}

/** Assignments of each role that are `ACTIVE` and within their validity at `now`, by role ID. */
export async function countEffectiveAssignments(
  tx: Tx,
  tenantId: TenantId,
  now: Instant,
): Promise<ReadonlyMap<string, number>> {
  const at = new Date(now);
  const rows = await db(tx)
    .selectFrom('role_members')
    .select((eb) => ['role_id', eb.fn.countAll<string>().as('count')])
    .where('tenant_id', '=', tenantId)
    .where('status', '=', 'ACTIVE')
    .where('role_id', 'is not', null)
    .where('valid_from', '<=', at)
    .where((eb) => eb.or([eb('valid_until', 'is', null), eb('valid_until', '>', at)]))
    .groupBy('role_id')
    .execute();
  const counts = new Map<string, number>();
  for (const row of rows) if (row.role_id !== null) counts.set(row.role_id, Number(row.count));
  return counts;
}

/** A role's `role_members` row as stored (mapping members are not role assignments). */
export type StoredAssignment = {
  readonly id: string;
  readonly roleId: string;
  readonly roleKey: string;
  readonly principalType: 'USER' | 'GROUP';
  readonly principalId: string;
  readonly displayName: string | null;
  readonly scopeKind: 'TENANT' | 'PROCEDURE' | 'ORG_UNIT';
  readonly scopeId: string | null;
  readonly validFrom: Date;
  readonly validUntil: Date | null;
  readonly status: 'ACTIVE' | 'REVOKED';
  readonly grantedBy: string;
  readonly grantedAt: Date;
  readonly revokedBy: string | null;
  readonly revokedAt: Date | null;
  readonly revision: number;
};

function assignments(tx: Tx, tenantId: TenantId) {
  return db(tx)
    .selectFrom('role_members as m')
    .innerJoin('roles as r', (join) =>
      join.onRef('r.tenant_id', '=', 'm.tenant_id').onRef('r.id', '=', 'm.role_id'),
    )
    .leftJoin('tenant_users as u', (join) =>
      join
        .onRef('u.tenant_id', '=', 'm.tenant_id')
        .onRef('u.account_id', '=', 'm.principal_id')
        .on('m.principal_type', '=', 'USER'),
    )
    .select([
      'm.id',
      'm.role_id',
      'r.key as role_key',
      'm.principal_type',
      'm.principal_id',
      'm.principal_display_cache',
      'u.display_name_cache',
      'm.scope_kind',
      'm.scope_id',
      'm.valid_from',
      'm.valid_until',
      'm.status',
      'm.granted_by',
      'm.granted_at',
      'm.revoked_by',
      'm.revoked_at',
      'm.revision',
    ])
    .where('m.tenant_id', '=', tenantId);
}

type AssignmentRow = Awaited<ReturnType<ReturnType<typeof assignments>['executeTakeFirstOrThrow']>>;

function assignmentOf(row: AssignmentRow): StoredAssignment {
  return {
    id: row.id,
    roleId: row.role_id ?? '',
    roleKey: row.role_key,
    principalType: row.principal_type,
    principalId: row.principal_id,
    displayName: row.principal_display_cache ?? row.display_name_cache ?? null,
    scopeKind: row.scope_kind,
    scopeId: row.scope_id,
    validFrom: row.valid_from,
    validUntil: row.valid_until,
    status: row.status,
    grantedBy: row.granted_by,
    grantedAt: row.granted_at,
    revokedBy: row.revoked_by,
    revokedAt: row.revoked_at,
    revision: Number(row.revision),
  };
}

/** A role assignment by ID; `null` for a mapping member or an ID the tenant does not have. */
export async function readAssignment(
  tx: Tx,
  tenantId: TenantId,
  memberId: string,
): Promise<StoredAssignment | null> {
  const row = await assignments(tx, tenantId).where('m.id', '=', memberId).executeTakeFirst();
  return row === undefined ? null : assignmentOf(row);
}

export type AssignmentTarget = {
  readonly roleId: string;
  readonly principalType: 'USER' | 'GROUP';
  readonly principalId: string;
  readonly scopeKind: 'TENANT' | 'PROCEDURE';
  readonly scopeId: string | null;
};

/** The `ACTIVE` assignment of the role to the principal at the scope, valid or not. */
export async function findActiveAssignment(
  tx: Tx,
  tenantId: TenantId,
  target: AssignmentTarget,
): Promise<StoredAssignment | null> {
  const row = await assignments(tx, tenantId)
    .where('m.status', '=', 'ACTIVE')
    .where('m.role_id', '=', target.roleId)
    .where('m.principal_type', '=', target.principalType)
    .where('m.principal_id', '=', target.principalId)
    .where('m.scope_kind', '=', target.scopeKind)
    .where('m.scope_id', target.scopeId === null ? 'is' : '=', target.scopeId)
    .executeTakeFirst();
  return row === undefined ? null : assignmentOf(row);
}

/**
 * Inserts an `ACTIVE` assignment; `false` when an active one with the same role, principal and
 * scope exists already (`role_members_active_key`).
 */
export async function insertAssignment(
  tx: Tx,
  tenantId: TenantId,
  row: AssignmentTarget & {
    readonly id: string;
    readonly displayName: string | null;
    readonly validFrom: Instant;
    readonly validUntil: Instant | null;
    readonly grantedBy: string;
    readonly now: Instant;
  },
): Promise<boolean> {
  const inserted = await db(tx)
    .insertInto('role_members')
    .values({
      id: row.id,
      tenant_id: tenantId,
      role_id: row.roleId,
      role_mapping_id: null,
      principal_type: row.principalType,
      principal_id: row.principalId,
      principal_display_cache: row.displayName?.slice(0, 256) ?? null,
      scope_kind: row.scopeKind,
      scope_id: row.scopeId,
      valid_from: row.validFrom,
      valid_until: row.validUntil === null ? null : new Date(row.validUntil),
      granted_by: row.grantedBy,
      granted_at: row.now,
      created_at: row.now,
      updated_at: row.now,
    })
    .onConflict((oc) => oc.doNothing())
    .returning('id')
    .executeTakeFirst();
  return inserted !== undefined;
}

/**
 * Revokes an `ACTIVE` assignment the caller locked at `revision`; `false` when the row is no
 * longer that (S02-DR-020).
 */
export async function revokeAssignment(
  tx: Tx,
  tenantId: TenantId,
  memberId: string,
  change: {
    readonly revision: number;
    readonly revokedBy: string;
    readonly reason: string;
    readonly now: Instant;
  },
): Promise<boolean> {
  const result = await db(tx)
    .updateTable('role_members')
    .set({
      status: 'REVOKED',
      revoked_by: change.revokedBy,
      revoked_at: change.now,
      revocation_reason: change.reason,
      updated_at: change.now,
      revision: change.revision + 1,
    })
    .where('tenant_id', '=', tenantId)
    .where('id', '=', memberId)
    .where('status', '=', 'ACTIVE')
    .where('revision', '=', String(change.revision))
    .executeTakeFirst();
  return result.numUpdatedRows === 1n;
}

/**
 * Up to `limit` assignments that make an administrator now (S03-DR-028/029): `ACTIVE`, within
 * their validity, tenant-wide, of one of `roleIds`, held by a user (groups never count) whose
 * directory entry is active and Atlassian, or who has none yet. By ID.
 */
export async function effectiveAdminAssignments(
  tx: Tx,
  tenantId: TenantId,
  query: { readonly roleIds: readonly string[]; readonly now: Instant; readonly limit: number },
): Promise<{ readonly id: string; readonly accountId: string }[]> {
  if (query.roleIds.length === 0) return [];
  const at = new Date(query.now);
  const rows = await db(tx)
    .selectFrom('role_members as m')
    .leftJoin('tenant_users as u', (join) =>
      join.onRef('u.tenant_id', '=', 'm.tenant_id').onRef('u.account_id', '=', 'm.principal_id'),
    )
    .select(['m.id', 'm.principal_id'])
    .where('m.tenant_id', '=', tenantId)
    .where('m.status', '=', 'ACTIVE')
    .where('m.principal_type', '=', 'USER')
    .where('m.scope_kind', '=', 'TENANT')
    .where('m.role_id', 'in', query.roleIds)
    .where('m.valid_from', '<=', at)
    .where((eb) => eb.or([eb('m.valid_until', 'is', null), eb('m.valid_until', '>', at)]))
    .where((eb) =>
      eb.or([
        eb('u.account_id', 'is', null),
        eb.and([eb('u.status', '=', 'ACTIVE'), eb('u.account_type', '=', 'atlassian')]),
      ]),
    )
    .orderBy('m.id')
    .limit(query.limit)
    .execute();
  return rows.map((row) => ({ id: row.id, accountId: row.principal_id }));
}

/** One page of role assignments by ID, after `after`. */
export async function listAssignments(
  tx: Tx,
  tenantId: TenantId,
  query: {
    readonly roleId?: string;
    readonly principal?: { readonly type: 'USER' | 'GROUP'; readonly id: string };
    readonly includeRevoked: boolean;
    readonly after: string | null;
    readonly limit: number;
  },
): Promise<StoredAssignment[]> {
  let select = assignments(tx, tenantId);
  if (query.roleId !== undefined) select = select.where('m.role_id', '=', query.roleId);
  if (query.principal !== undefined) {
    select = select
      .where('m.principal_type', '=', query.principal.type)
      .where('m.principal_id', '=', query.principal.id);
  }
  if (!query.includeRevoked) select = select.where('m.status', '=', 'ACTIVE');
  if (query.after !== null) select = select.where('m.id', '>', query.after);
  const rows = await select.orderBy('m.id').limit(query.limit).execute();
  return rows.map(assignmentOf);
}

/** A `tenant_users` row as `listTenantUsers` shows it (no emails are stored, S03-DR-023). */
export type StoredTenantUser = {
  readonly accountId: string;
  readonly accountType: string;
  readonly status: string;
  readonly displayName: string | null;
  readonly firstSeenAt: Date;
  readonly lastSeenAt: Date | null;
};

const USER_COLUMNS = [
  'account_id',
  'account_type',
  'status',
  'display_name_cache',
  'first_seen_at',
  'last_seen_at',
] as const;

function tenantUserOf(row: {
  account_id: string;
  account_type: string;
  status: string;
  display_name_cache: string | null;
  first_seen_at: Date;
  last_seen_at: Date | null;
}): StoredTenantUser {
  return {
    accountId: row.account_id,
    accountType: row.account_type,
    status: row.status,
    displayName: row.display_name_cache,
    firstSeenAt: row.first_seen_at,
    lastSeenAt: row.last_seen_at,
  };
}

/** One page of the directory by account ID, after `after`. */
export async function listTenantUsers(
  tx: Tx,
  tenantId: TenantId,
  query: { readonly status?: string; readonly after: string | null; readonly limit: number },
): Promise<StoredTenantUser[]> {
  let select = db(tx)
    .selectFrom('tenant_users')
    .select(USER_COLUMNS)
    .where('tenant_id', '=', tenantId);
  if (query.status !== undefined) select = select.where('status', '=', query.status);
  if (query.after !== null) select = select.where('account_id', '>', query.after);
  const rows = await select.orderBy('account_id').limit(query.limit).execute();
  return rows.map(tenantUserOf);
}

/** `query` as a literal `LIKE` fragment: its wildcards and the escape character are escaped. */
const likeLiteral = (query: string): string => query.replace(/[\\%_]/g, (c) => `\\${c}`);

/**
 * Directory entries whose account ID starts with `query` or whose cached display name contains it
 * (case-insensitive), by account ID.
 */
export async function searchTenantUsers(
  tx: Tx,
  tenantId: TenantId,
  query: { readonly text: string; readonly limit: number },
): Promise<StoredTenantUser[]> {
  const literal = likeLiteral(query.text);
  const rows = await db(tx)
    .selectFrom('tenant_users')
    .select(USER_COLUMNS)
    .where('tenant_id', '=', tenantId)
    .where((eb) =>
      eb.or([
        eb('account_id', 'like', `${literal}%`),
        eb('display_name_cache', 'ilike', `%${literal}%`),
      ]),
    )
    .orderBy('account_id')
    .limit(query.limit)
    .execute();
  return rows.map(tenantUserOf);
}
