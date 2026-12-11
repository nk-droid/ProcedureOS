import { AGGREGATE_NAME_PATTERN } from '@procedureos/contracts';
import type { AggregateLock, Tx } from '@procedureos/contracts';
import { KernelInvariantError } from '../errors/invariant.js';
import { quoteIdent, quoteTable } from './identifiers.js';
import { markLocked, txClient, txTenant } from './tx.js';

/** The generic lock for a tenant table with `id` and `revision` columns (S02-DR-020). */
export type TableLockSpec = {
  readonly aggregate: string;
  /** `table` or `schema.table`; must carry `tenant_id`. */
  readonly table: string;
  readonly idColumn?: string;
  readonly revisionColumn?: string;
};

function checkName(aggregate: string): void {
  if (!AGGREGATE_NAME_PATTERN.test(aggregate)) {
    throw new KernelInvariantError(
      'locks.invalid_aggregate',
      `invalid aggregate name: ${aggregate}`,
    );
  }
}

/**
 * `SELECT revision … WHERE tenant_id = <tx tenant> AND id = $1 FOR UPDATE`. The tenant predicate
 * repeats what RLS enforces (defense in depth, S02-DR-054).
 */
export function tableAggregateLock(spec: TableLockSpec): AggregateLock {
  checkName(spec.aggregate);
  const sql =
    `SELECT ${quoteIdent(spec.revisionColumn ?? 'revision')} AS revision ` +
    `FROM ${quoteTable(spec.table)} ` +
    `WHERE "tenant_id" = $1 AND ${quoteIdent(spec.idColumn ?? 'id')} = $2 FOR UPDATE`;
  return {
    aggregate: spec.aggregate,
    async lock(tx: Tx, id: string) {
      const result = await txClient(tx).query<{ revision: string | number }>(sql, [
        txTenant(tx),
        id,
      ]);
      const row = result.rows[0];
      return row === undefined ? null : { revision: Number(row.revision) };
    },
  };
}

/**
 * Aggregate locks by name (S02-DR-020/021). The command pipeline locks every `expected` aggregate
 * through this registry; a successful lock is recorded on the transaction so that
 * `updateWithRevision` can refuse rows that were never locked.
 */
export class AggregateLockRegistry {
  readonly #locks = new Map<string, AggregateLock>();

  /** Registers a custom lock or the generic table lock; names are unique across modules. */
  register(lock: AggregateLock | TableLockSpec): AggregateLock {
    const registered = 'lock' in lock ? lock : tableAggregateLock(lock);
    checkName(registered.aggregate);
    if (this.#locks.has(registered.aggregate)) {
      throw new KernelInvariantError(
        'locks.duplicate_aggregate',
        `aggregate lock already registered: ${registered.aggregate}`,
      );
    }
    this.#locks.set(registered.aggregate, registered);
    return registered;
  }

  has(aggregate: string): boolean {
    return this.#locks.has(aggregate);
  }

  names(): string[] {
    return [...this.#locks.keys()].sort();
  }

  /** Locks one aggregate row; `null` when it does not exist in the transaction's tenant. */
  async lock(tx: Tx, aggregate: string, id: string): Promise<{ readonly revision: number } | null> {
    const lock = this.#locks.get(aggregate);
    if (lock === undefined) {
      throw new KernelInvariantError(
        'locks.unknown_aggregate',
        `no lock registered for ${aggregate}`,
      );
    }
    const locked = await lock.lock(tx, id);
    if (locked !== null) markLocked(tx, aggregate, id);
    return locked;
  }
}
