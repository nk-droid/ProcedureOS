import { txClient, withKernelTx } from '../db/tx.js';
import type { Database } from '../db/tx.js';

/**
 * Audit partition maintenance (S02 design §5.14; S02-DR-070). `kernel.ensure_audit_partitions`
 * (migration 0002, `SECURITY DEFINER`) creates the current month and the next three as `pos_kernel`
 * calls it; rows in the DEFAULT partition mean a month was missing when they were written (E-15),
 * reported as `pos_audit_default_partition_rows` for an operator to move (`pos-ops partitions
 * move-default`).
 */

/** Months kept ahead of the current one (S02-DR-070). */
export const AUDIT_FUTURE_MONTHS = 3;
/** The DEFAULT partition count stops here: any row is an alert, the exact number is not. */
export const DEFAULT_PARTITION_COUNT_CAP = 100_000;

export type PartitionsResult = {
  /** Partitions this run created. */
  readonly created: number;
  /** Rows in `audit_events_default`, at most {@link DEFAULT_PARTITION_COUNT_CAP}. */
  readonly defaultRows: number;
};

export async function ensureAuditPartitions(
  db: Database,
  options: { readonly months?: number; readonly signal?: AbortSignal } = {},
): Promise<PartitionsResult> {
  const months = options.months ?? AUDIT_FUTURE_MONTHS;
  return withKernelTx(
    db,
    async (tx) => {
      const client = txClient(tx);
      const created = await client.query<{ created: number }>(
        'SELECT kernel.ensure_audit_partitions($1) AS created',
        [months],
      );
      const rows = await client.query<{ rows: number }>(
        `SELECT count(*)::int AS rows
           FROM (SELECT 1 FROM kernel.audit_events_default LIMIT $1) AS capped`,
        [DEFAULT_PARTITION_COUNT_CAP],
      );
      return { created: created.rows[0]?.created ?? 0, defaultRows: rows.rows[0]?.rows ?? 0 };
    },
    { timeoutMs: 30_000, ...(options.signal === undefined ? {} : { signal: options.signal }) },
  );
}
