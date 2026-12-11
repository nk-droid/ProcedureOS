import type { Instant, TenantId, Tx } from '@procedureos/contracts';
import { moduleDb } from '@procedureos/kernel';
import type { IamTables } from './schema.js';

/*
 * Role mappings and their members as the T03-017 commands and queries read and write them
 * (`role_mappings`, `role_members` of mappings). Every statement names the tenant: RLS repeats the
 * predicate, it does not replace it (S02-DR-054). The app layer validates values. A member is
 * revoked through `revokeAssignment`, which serves every `role_members` row.
 */

const db = (tx: Tx) => moduleDb<IamTables>(tx);

/** A `role_mappings` row as stored. */
export type StoredRoleMapping = {
  readonly id: string;
  readonly key: string;
  readonly name: string;
  readonly description: string;
  readonly purpose: 'APPROVAL' | 'TASK' | 'BOTH';
  readonly requiredPermissions: readonly string[];
  readonly status: 'ACTIVE' | 'ARCHIVED';
  readonly createdBy: string;
  readonly createdAt: Date;
  readonly updatedAt: Date;
  readonly revision: number;
};

const MAPPING_COLUMNS = [
  'id',
  'key',
  'name',
  'description',
  'purpose',
  'required_permissions',
  'status',
  'created_by',
  'created_at',
  'updated_at',
  'revision',
] as const;

function mappingOf(row: {
  id: string;
  key: string;
  name: string;
  description: string;
  purpose: 'APPROVAL' | 'TASK' | 'BOTH';
  required_permissions: string[];
  status: 'ACTIVE' | 'ARCHIVED';
  created_by: string;
  created_at: Date;
  updated_at: Date;
  revision: string;
}): StoredRoleMapping {
  return {
    id: row.id,
    key: row.key,
    name: row.name,
    description: row.description,
    purpose: row.purpose,
    requiredPermissions: row.required_permissions,
    status: row.status,
    createdBy: row.created_by,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    revision: Number(row.revision),
  };
}

export async function readRoleMappingByKey(
  tx: Tx,
  tenantId: TenantId,
  key: string,
): Promise<StoredRoleMapping | null> {
  const row = await db(tx)
    .selectFrom('role_mappings')
    .select(MAPPING_COLUMNS)
    .where('tenant_id', '=', tenantId)
    .where('key', '=', key)
    .executeTakeFirst();
  return row === undefined ? null : mappingOf(row);
}

/** The tenant's role mappings; archived ones only when asked for. Unordered. */
export async function readRoleMappings(
  tx: Tx,
  tenantId: TenantId,
  options: { readonly includeArchived: boolean },
): Promise<StoredRoleMapping[]> {
  let query = db(tx)
    .selectFrom('role_mappings')
    .select(MAPPING_COLUMNS)
    .where('tenant_id', '=', tenantId);
  if (!options.includeArchived) query = query.where('status', '=', 'ACTIVE');
  const rows = await query.execute();
  return rows.map(mappingOf);
}

/** Inserts an `ACTIVE` mapping at revision 1; `false` when the tenant has the key already. */
export async function insertRoleMapping(
  tx: Tx,
  tenantId: TenantId,
  row: {
    readonly id: string;
    readonly key: string;
    readonly name: string;
    readonly description: string;
    readonly purpose: 'APPROVAL' | 'TASK' | 'BOTH';
    readonly requiredPermissions: readonly string[];
    readonly createdBy: string;
    readonly now: Instant;
  },
): Promise<boolean> {
  const inserted = await db(tx)
    .insertInto('role_mappings')
    .values({
      id: row.id,
      tenant_id: tenantId,
      key: row.key,
      name: row.name,
      description: row.description,
      purpose: row.purpose,
      required_permissions: [...row.requiredPermissions],
      created_by: row.createdBy,
      created_at: row.now,
      updated_at: row.now,
    })
    .onConflict((oc) => oc.doNothing())
    .returning('id')
    .executeTakeFirst();
  return inserted !== undefined;
}

/**
 * Writes the mutable columns of a mapping the caller locked at `revision` and increments it;
 * `false` when the row is no longer at that revision (S02-DR-020). The key never changes.
 */
export async function writeRoleMapping(
  tx: Tx,
  tenantId: TenantId,
  mappingId: string,
  change: {
    readonly revision: number;
    readonly values: {
      readonly name: string;
      readonly description: string;
      readonly purpose: 'APPROVAL' | 'TASK' | 'BOTH';
      readonly requiredPermissions: readonly string[];
      readonly status: 'ACTIVE' | 'ARCHIVED';
    };
    readonly now: Instant;
  },
): Promise<boolean> {
  const { values } = change;
  const result = await db(tx)
    .updateTable('role_mappings')
    .set({
      name: values.name,
      description: values.description,
      purpose: values.purpose,
      required_permissions: [...values.requiredPermissions],
      status: values.status,
      updated_at: change.now,
      revision: change.revision + 1,
    })
    .where('tenant_id', '=', tenantId)
    .where('id', '=', mappingId)
    .where('revision', '=', String(change.revision))
    .executeTakeFirst();
  return result.numUpdatedRows === 1n;
}

/** Members of each mapping that are `ACTIVE` and within their validity at `now`, by mapping ID. */
export async function countEffectiveMappingMembers(
  tx: Tx,
  tenantId: TenantId,
  now: Instant,
): Promise<ReadonlyMap<string, number>> {
  const at = new Date(now);
  const rows = await db(tx)
    .selectFrom('role_members')
    .select((eb) => ['role_mapping_id', eb.fn.countAll<string>().as('count')])
    .where('tenant_id', '=', tenantId)
    .where('status', '=', 'ACTIVE')
    .where('role_mapping_id', 'is not', null)
    .where('valid_from', '<=', at)
    .where((eb) => eb.or([eb('valid_until', 'is', null), eb('valid_until', '>', at)]))
    .groupBy('role_mapping_id')
    .execute();
  const counts = new Map<string, number>();
  for (const row of rows) {
    if (row.role_mapping_id !== null) counts.set(row.role_mapping_id, Number(row.count));
  }
  return counts;
}

/** A mapping's `role_members` row as stored (role assignments are not mapping members). */
export type StoredMappingMember = {
  readonly id: string;
  readonly mappingId: string;
  readonly mappingKey: string;
  readonly principalType: 'USER' | 'GROUP';
  readonly principalId: string;
  readonly displayName: string | null;
  readonly memberDecisionGrant: boolean;
  readonly validFrom: Date;
  readonly validUntil: Date | null;
  readonly status: 'ACTIVE' | 'REVOKED';
  readonly grantedBy: string;
  readonly grantedAt: Date;
  readonly revokedBy: string | null;
  readonly revokedAt: Date | null;
  readonly revision: number;
};

function mappingMembers(tx: Tx, tenantId: TenantId) {
  return db(tx)
    .selectFrom('role_members as m')
    .innerJoin('role_mappings as p', (join) =>
      join.onRef('p.tenant_id', '=', 'm.tenant_id').onRef('p.id', '=', 'm.role_mapping_id'),
    )
    .leftJoin('tenant_users as u', (join) =>
      join
        .onRef('u.tenant_id', '=', 'm.tenant_id')
        .onRef('u.account_id', '=', 'm.principal_id')
        .on('m.principal_type', '=', 'USER'),
    )
    .select([
      'm.id',
      'm.role_mapping_id',
      'p.key as mapping_key',
      'm.principal_type',
      'm.principal_id',
      'm.principal_display_cache',
      'u.display_name_cache',
      'm.member_decision_grant',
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

type MemberRow = Awaited<ReturnType<ReturnType<typeof mappingMembers>['executeTakeFirstOrThrow']>>;

function memberOf(row: MemberRow): StoredMappingMember {
  return {
    id: row.id,
    mappingId: row.role_mapping_id ?? '',
    mappingKey: row.mapping_key,
    principalType: row.principal_type,
    principalId: row.principal_id,
    displayName: row.principal_display_cache ?? row.display_name_cache ?? null,
    memberDecisionGrant: row.member_decision_grant,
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

/** A mapping member by ID; `null` for a role assignment or an ID the tenant does not have. */
export async function readMappingMember(
  tx: Tx,
  tenantId: TenantId,
  memberId: string,
): Promise<StoredMappingMember | null> {
  const row = await mappingMembers(tx, tenantId).where('m.id', '=', memberId).executeTakeFirst();
  return row === undefined ? null : memberOf(row);
}

export type MappingMemberTarget = {
  readonly mappingId: string;
  readonly principalType: 'USER' | 'GROUP';
  readonly principalId: string;
};

/** The `ACTIVE` tenant-wide member of the mapping for the principal, valid or not. */
export async function findActiveMappingMember(
  tx: Tx,
  tenantId: TenantId,
  target: MappingMemberTarget,
): Promise<StoredMappingMember | null> {
  const row = await mappingMembers(tx, tenantId)
    .where('m.status', '=', 'ACTIVE')
    .where('m.role_mapping_id', '=', target.mappingId)
    .where('m.principal_type', '=', target.principalType)
    .where('m.principal_id', '=', target.principalId)
    .where('m.scope_kind', '=', 'TENANT')
    .executeTakeFirst();
  return row === undefined ? null : memberOf(row);
}

/**
 * Inserts an `ACTIVE` tenant-wide member; `false` when an active one with the same mapping and
 * principal exists already (`role_members_active_key`).
 */
export async function insertMappingMember(
  tx: Tx,
  tenantId: TenantId,
  row: MappingMemberTarget & {
    readonly id: string;
    readonly memberDecisionGrant: boolean;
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
      role_id: null,
      role_mapping_id: row.mappingId,
      principal_type: row.principalType,
      principal_id: row.principalId,
      principal_display_cache: null,
      scope_kind: 'TENANT',
      scope_id: null,
      member_decision_grant: row.memberDecisionGrant,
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

/** Up to `limit` members of a mapping by ID (oldest first); removed ones only when asked for. */
export async function listMappingMembers(
  tx: Tx,
  tenantId: TenantId,
  query: { readonly mappingId: string; readonly includeRevoked: boolean; readonly limit: number },
): Promise<StoredMappingMember[]> {
  let select = mappingMembers(tx, tenantId).where('m.role_mapping_id', '=', query.mappingId);
  if (!query.includeRevoked) select = select.where('m.status', '=', 'ACTIVE');
  const rows = await select.orderBy('m.id').limit(query.limit).execute();
  return rows.map(memberOf);
}
