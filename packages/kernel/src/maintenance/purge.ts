import { formatInstant } from '@procedureos/contracts';
import type { Clock, Instant } from '@procedureos/contracts';
import { mapPgError } from '../db/pg-errors.js';
import { txClient, withKernelTx } from '../db/tx.js';
import type { Database } from '../db/tx.js';
import { KernelInvariantError } from '../errors/invariant.js';

/**
 * Retention purges of kernel tables (S02-DR-045, S02-DR-097), run hourly by kernel cron tasks as
 * `pos_kernel` through its `kernel_all` policies. Each batch deletes at most 5,000 rows in its own
 * short transaction, so a purge never holds locks for long; a run that meets contention stops and
 * the next run continues.
 *
 * - One purge of a table runs at a time: each batch takes a transaction advisory lock per table and
 *   a batch that cannot take it ends the run (another instance is purging).
 * - Outbox rows another transaction holds are skipped (`FOR UPDATE SKIP LOCKED`).
 * - `pos_kernel` may only read and delete idempotency records, and `FOR UPDATE` needs `UPDATE`, so
 *   that purge deletes without skipping. Requests never lock an expired record (claims insert with
 *   `ON CONFLICT DO NOTHING` and complete only their own placeholder), so only an operator's lock
 *   can stand in its way: the batch gives up after the kernel's 2 s lock timeout and the run stops.
 *
 * Deferred until their tables exist: `kernel.inbound.purge` (S02-DR-098, `inbound_events`, T02-032;
 * keeps the highest-revision `PROCESSED` row per ordering key) and `kernel.dlq.purge`
 * (`dead_letter_items`, T02-035).
 */

/** S02-DR-045. */
export const PURGE_BATCH_SIZE = 5_000;
/** Bounds one run (1,000,000 rows at the default batch size); the next run continues. */
export const DEFAULT_PURGE_MAX_BATCHES = 200;
/** `PUBLISHED` outbox rows are kept 7 days after `published_at` (S02-DR-097, R1). */
export const OUTBOX_RETENTION_MS = 7 * 24 * 60 * 60 * 1000;
/** Per batch; a batch is one indexed delete of at most {@link PURGE_BATCH_SIZE} rows. */
export const PURGE_STATEMENT_TIMEOUT_MS = 30_000;

/** `lock_timeout` expired. */
const LOCK_NOT_AVAILABLE = '55P03';

export const PURGE_TARGETS = ['idempotency_records', 'outbox_events'] as const;
export type PurgeTarget = (typeof PURGE_TARGETS)[number];

type Purge = {
  /** `$1` the cutoff instant, `$2` the batch size. */
  readonly statement: string;
  readonly cutoff: (now: number) => number;
  /** Transaction advisory lock: one purge of the table at a time. */
  readonly lockKey: string;
};

const PURGES: Readonly<Record<PurgeTarget, Purge>> = {
  // Expired `P7D` records only; `PERMANENT` records have no expiry and stay until tenant deletion.
  idempotency_records: {
    statement: `
      DELETE FROM kernel.idempotency_records AS r
       USING (SELECT tenant_id, principal_key, command, idempotency_key
                FROM kernel.idempotency_records
               WHERE retention = 'P7D' AND expires_at < $1::timestamptz
               ORDER BY expires_at
               LIMIT $2) AS expired
       WHERE (r.tenant_id, r.principal_key, r.command, r.idempotency_key)
           = (expired.tenant_id, expired.principal_key, expired.command, expired.idempotency_key)`,
    cutoff: (now) => now,
    lockKey: '7253110011',
  },
  // `PENDING` and `DEAD_LETTERED` rows are never purged automatically.
  outbox_events: {
    statement: `
      DELETE FROM kernel.outbox_events AS o
       USING (SELECT id FROM kernel.outbox_events
               WHERE status = 'PUBLISHED' AND published_at < $1::timestamptz
               ORDER BY published_at
               LIMIT $2
                 FOR UPDATE SKIP LOCKED) AS published
       WHERE o.id = published.id`,
    cutoff: (now) => now - OUTBOX_RETENTION_MS,
    lockKey: '7253110012',
  },
};

export type PurgeOptions = {
  readonly batchSize?: number;
  readonly maxBatches?: number;
  /** Stops between batches; a batch in flight rolls back. */
  readonly signal?: AbortSignal;
};

export type PurgeResult = {
  readonly target: PurgeTarget;
  /** Rows older than this were due. */
  readonly cutoff: Instant;
  readonly deleted: number;
  readonly batches: number;
  /** `false` when the run stopped with rows possibly still due (`maxBatches`, contention). */
  readonly complete: boolean;
  /** The run stopped early: another purge of the table ran, or a row stayed locked. */
  readonly contended: boolean;
  readonly durationMs: number;
};

/** Deletes the rows of `target` that are past retention, batch by batch (see module comment). */
export async function purgeExpired(
  db: Database,
  clock: Clock,
  target: PurgeTarget,
  options: PurgeOptions = {},
): Promise<PurgeResult> {
  const batchSize = options.batchSize ?? PURGE_BATCH_SIZE;
  const maxBatches = options.maxBatches ?? DEFAULT_PURGE_MAX_BATCHES;
  if (![batchSize, maxBatches].every((n) => Number.isInteger(n) && n >= 1)) {
    throw new KernelInvariantError(
      'maintenance.invalid_purge',
      'batchSize and maxBatches must be positive integers',
    );
  }
  const purge = PURGES[target];
  const started = Date.parse(clock.now());
  const cutoff = formatInstant(new Date(purge.cutoff(started)));
  const signal = options.signal;
  let deleted = 0;
  let batches = 0;
  let full = true;
  let contended = false;
  while (full && batches < maxBatches && signal?.aborted !== true) {
    let count: number | null;
    try {
      count = await withKernelTx(
        db,
        async (tx) => {
          const client = txClient(tx);
          const lock = await client.query<{ locked: boolean }>(
            'SELECT pg_try_advisory_xact_lock($1::bigint) AS locked',
            [purge.lockKey],
          );
          if (lock.rows[0]?.locked !== true) return null;
          const result = await client.query(purge.statement, [cutoff, batchSize]);
          return result.rowCount ?? 0;
        },
        { timeoutMs: PURGE_STATEMENT_TIMEOUT_MS, ...(signal === undefined ? {} : { signal }) },
      );
    } catch (error) {
      if (mapPgError(error).sqlstate !== LOCK_NOT_AVAILABLE) throw error;
      count = null;
    }
    if (count === null) {
      contended = true;
      break;
    }
    batches += 1;
    deleted += count;
    full = count === batchSize;
  }
  return {
    target,
    cutoff,
    deleted,
    batches,
    complete: !full && !contended,
    contended,
    durationMs: Math.max(0, Date.parse(clock.now()) - started),
  };
}
