import type { Instant, TenantId, Tx } from '@procedureos/contracts';
import { moduleDb } from '@procedureos/kernel';
import type { IamTables } from './schema.js';

const db = (tx: Tx) => moduleDb<IamTables>(tx);

/** A `tenant_users` row as stored; the app layer validates the values. */
export type StoredDirectoryEntry = {
  readonly accountType: string;
  readonly status: string;
  /** `jsonb` as node-postgres decodes it; `null` before the first group sync. */
  readonly groupMemberships: unknown;
};

/** `tenant_users.group_memberships` (S03 design §3.11 `GroupMembershipsCache`). */
export type StoredGroupMemberships = {
  readonly groupIds: readonly string[];
  readonly syncedAt: Instant;
  readonly truncated: boolean;
  readonly source: 'GATEWAY';
};

/** `display_name_cache` holds at most this many characters (migration 0005). */
const DISPLAY_NAME_MAX = 256;

export async function readDirectoryEntry(
  tx: Tx,
  tenantId: TenantId,
  accountId: string,
): Promise<StoredDirectoryEntry | null> {
  const row = await db(tx)
    .selectFrom('tenant_users')
    .select(['account_type', 'status', 'group_memberships'])
    .where('tenant_id', '=', tenantId)
    .where('account_id', '=', accountId)
    .executeTakeFirst();
  return row === undefined
    ? null
    : {
        accountType: row.account_type,
        status: row.status,
        groupMemberships: row.group_memberships,
      };
}

/**
 * Adds an account on its first verified request (JIT, S03-DR-022). A row another transaction
 * added first is kept as it is.
 */
export async function insertDirectoryEntry(
  tx: Tx,
  tenantId: TenantId,
  entry: {
    readonly accountId: string;
    readonly accountType: string;
    readonly status: string;
    readonly displayName: string | null;
  },
): Promise<void> {
  await db(tx)
    .insertInto('tenant_users')
    .values({
      tenant_id: tenantId,
      account_id: entry.accountId,
      account_type: entry.accountType,
      status: entry.status,
      display_name_cache: entry.displayName?.slice(0, DISPLAY_NAME_MAX) ?? null,
      status_checked_at: new Date(),
    })
    .onConflict((oc) => oc.columns(['tenant_id', 'account_id']).doNothing())
    .execute();
}

/** Replaces the account's cached groups (S03-DR-025); a missing row is left missing. */
export async function writeGroupMemberships(
  tx: Tx,
  tenantId: TenantId,
  accountId: string,
  memberships: StoredGroupMemberships,
): Promise<void> {
  await db(tx)
    .updateTable('tenant_users')
    .set({ group_memberships: JSON.stringify(memberships), updated_at: new Date() })
    .where('tenant_id', '=', tenantId)
    .where('account_id', '=', accountId)
    .execute();
}

/** A directory row as role-mapping resolution reads it. */
export type DirectoryRecord = {
  readonly accountType: string;
  readonly status: string;
  readonly displayName: string | null;
};

/** Account IDs per `IN` list, so one statement's parameters stay bounded. */
const READ_BATCH = 1_000;

/** The directory rows of `accountIds` that exist, by account ID. */
export async function readDirectoryRecords(
  tx: Tx,
  tenantId: TenantId,
  accountIds: readonly string[],
): Promise<ReadonlyMap<string, DirectoryRecord>> {
  const records = new Map<string, DirectoryRecord>();
  for (let start = 0; start < accountIds.length; start += READ_BATCH) {
    const rows = await db(tx)
      .selectFrom('tenant_users')
      .select(['account_id', 'account_type', 'status', 'display_name_cache'])
      .where('tenant_id', '=', tenantId)
      .where('account_id', 'in', accountIds.slice(start, start + READ_BATCH))
      .execute();
    for (const row of rows) {
      records.set(row.account_id, {
        accountType: row.account_type,
        status: row.status,
        displayName: row.display_name_cache,
      });
    }
  }
  return records;
}

/**
 * The display names cached on a role mapping's active member rows (CONFIDENTIAL, presentation
 * only), keyed `USER:<accountId>` or `GROUP:<groupId>`.
 */
export async function readMemberDisplayNames(
  tx: Tx,
  tenantId: TenantId,
  mappingId: string,
): Promise<ReadonlyMap<string, string>> {
  const rows = await db(tx)
    .selectFrom('role_members')
    .select(['principal_type', 'principal_id', 'principal_display_cache'])
    .where('tenant_id', '=', tenantId)
    .where('role_mapping_id', '=', mappingId)
    .where('status', '=', 'ACTIVE')
    .execute();
  const names = new Map<string, string>();
  for (const row of rows) {
    if (row.principal_display_cache === null) continue;
    names.set(`${row.principal_type}:${row.principal_id}`, row.principal_display_cache);
  }
  return names;
}
