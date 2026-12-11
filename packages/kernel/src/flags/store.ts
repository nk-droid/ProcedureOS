import { FEATURE_FLAG_AGGREGATE, FlagValue, formatInstant } from '@procedureos/contracts';
import type { Instant, PrefixedId, TenantId, Tx } from '@procedureos/contracts';
import { tableAggregateLock } from '../db/aggregate-locks.js';
import { isLocked, markLocked, txClient, txTenant } from '../db/tx.js';
import { KernelInvariantError } from '../errors/invariant.js';
import type { StoredFlag } from './evaluator.js';

/**
 * `kernel.feature_flags` (S02 design §3.6). Kernel-internal: tenants change their overrides only
 * through `setFeatureFlag`. Every statement repeats the tenant predicate that RLS enforces
 * (S02-DR-054); global rows (`tenant_id IS NULL`) are read here and never written.
 */

/** Locks a tenant override by ID for S11 (`expected: [{ aggregate: 'feature_flag', … }]`). */
export const featureFlagLock = tableAggregateLock({
  aggregate: FEATURE_FLAG_AGGREGATE,
  table: 'kernel.feature_flags',
});

type Row = {
  id: string;
  key: string;
  tenant_id: string | null;
  value: unknown;
  revision: string | number;
  expires_at: Date | null;
};

const COLUMNS = 'id, key, tenant_id, value, revision, expires_at';

function stored(row: Row): StoredFlag {
  const value = FlagValue.safeParse(row.value);
  if (!value.success) {
    throw new KernelInvariantError('flags.invalid_row', `flag ${row.key} has an invalid value`);
  }
  return {
    id: row.id as PrefixedId<'ffl'>,
    key: row.key,
    tenantId: row.tenant_id as TenantId | null,
    value: value.data,
    revision: Number(row.revision),
    expiresAt: row.expires_at === null ? null : formatInstant(row.expires_at),
  };
}

/** The transaction tenant's overrides and the global rows of `keys`. */
export async function readFlags(tx: Tx, keys: readonly string[]): Promise<StoredFlag[]> {
  if (keys.length === 0) return [];
  const result = await txClient(tx).query<Row>(
    `SELECT ${COLUMNS} FROM kernel.feature_flags
      WHERE key = ANY($2::text[]) AND (tenant_id = $1 OR tenant_id IS NULL)`,
    [txTenant(tx), [...keys]],
  );
  return result.rows.map(stored);
}

/** The tenant's override of `key`, locked `FOR UPDATE` for the rest of the transaction. */
export async function lockOverride(tx: Tx, key: string): Promise<StoredFlag | null> {
  const result = await txClient(tx).query<Row>(
    `SELECT ${COLUMNS} FROM kernel.feature_flags WHERE tenant_id = $1 AND key = $2 FOR UPDATE`,
    [txTenant(tx), key],
  );
  const row = result.rows[0];
  if (row === undefined) return null;
  markLocked(tx, FEATURE_FLAG_AGGREGATE, row.id);
  return stored(row);
}

export type OverrideWrite = {
  readonly value: FlagValue;
  readonly reason: string;
  /** Principal reference, e.g. `user:<accountId>`. */
  readonly updatedBy: string;
  readonly now: Instant;
};

/**
 * Creates the tenant's override of `key` at revision 1; `null` when a concurrent transaction
 * created one first (it waits for that transaction, then skips the insert).
 */
export async function insertOverride(
  tx: Tx,
  id: PrefixedId<'ffl'>,
  key: string,
  write: OverrideWrite,
): Promise<StoredFlag | null> {
  const result = await txClient(tx).query<Row>(
    `INSERT INTO kernel.feature_flags
       (id, key, tenant_id, value, reason, updated_by, created_at, updated_at)
     VALUES ($2, $3, $1, $4::jsonb, $5, $6, $7, $7)
     ON CONFLICT (tenant_id, key) WHERE tenant_id IS NOT NULL DO NOTHING
     RETURNING ${COLUMNS}`,
    [txTenant(tx), id, key, JSON.stringify(write.value), write.reason, write.updatedBy, write.now],
  );
  const row = result.rows[0];
  return row === undefined ? null : stored(row);
}

function requireLocked(tx: Tx, current: StoredFlag): void {
  if (!isLocked(tx, FEATURE_FLAG_AGGREGATE, current.id)) {
    throw new KernelInvariantError(
      'repo.update_unlocked',
      `${FEATURE_FLAG_AGGREGATE} ${current.id} was changed without being locked in this transaction`,
    );
  }
}

/** Replaces a locked override's value; a set value has no expiry. Returns the next revision. */
export async function updateOverride(
  tx: Tx,
  current: StoredFlag,
  write: OverrideWrite,
): Promise<StoredFlag> {
  requireLocked(tx, current);
  const result = await txClient(tx).query<Row>(
    `UPDATE kernel.feature_flags
        SET value = $4::jsonb, reason = $5, updated_by = $6, expires_at = NULL,
            revision = revision + 1, updated_at = $7
      WHERE tenant_id = $1 AND id = $2 AND revision = $3
      RETURNING ${COLUMNS}`,
    [
      txTenant(tx),
      current.id,
      current.revision,
      JSON.stringify(write.value),
      write.reason,
      write.updatedBy,
      write.now,
    ],
  );
  const row = result.rows[0];
  if (row === undefined) {
    throw new KernelInvariantError('flags.locked_row_changed', `${current.id} changed under lock`);
  }
  return stored(row);
}

/** Deletes a locked override, so the global value or the default applies again. */
export async function deleteOverride(tx: Tx, current: StoredFlag): Promise<void> {
  requireLocked(tx, current);
  const result = await txClient(tx).query(
    'DELETE FROM kernel.feature_flags WHERE tenant_id = $1 AND id = $2 AND revision = $3',
    [txTenant(tx), current.id, current.revision],
  );
  if (result.rowCount !== 1) {
    throw new KernelInvariantError('flags.locked_row_changed', `${current.id} changed under lock`);
  }
}
