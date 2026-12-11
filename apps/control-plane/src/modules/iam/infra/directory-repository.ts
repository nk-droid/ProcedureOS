import type { TenantId, Tx } from '@procedureos/contracts';
import { moduleDb } from '@procedureos/kernel';
import type { IamTables } from './schema.js';

/** A `tenant_users` row as stored; the app layer validates the values. */
export type StoredDirectoryEntry = {
  readonly accountType: string;
  readonly status: string;
  /** `jsonb` as node-postgres decodes it; `null` before the first group sync. */
  readonly groupMemberships: unknown;
};

export async function readDirectoryEntry(
  tx: Tx,
  tenantId: TenantId,
  accountId: string,
): Promise<StoredDirectoryEntry | null> {
  const row = await moduleDb<IamTables>(tx)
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
