import { formatInstant } from '@procedureos/contracts';
import type { Clock, Instant } from '@procedureos/contracts';
import { mapPgError } from '../db/pg-errors.js';
import { txClient, withKernelTx } from '../db/tx.js';
import type { Database } from '../db/tx.js';
import { KernelInvariantError } from '../errors/invariant.js';
import { INBOUND_RETENTION_DAYS } from '../inbound/ledger.js';

/**
 * Retention purges of kernel tables (S02-DR-045, S02-DR-097, S02-DR-098; S02 design §3.5), run
 * hourly or daily by kernel cron tasks as `pos_kernel` through its `kernel_all` policies. Each batch deletes at most 5,000 rows in its own
 * short transaction, so a purge never holds locks for long; a run that meets contention stops and
 * the next run continues.
 *
 * - One purge of a table runs at a time: each batch takes a transaction advisory lock per table and
 *   a batch that cannot take it ends the run (another instance is purging).
 * - Outbox rows and dead-letter items another transaction holds are skipped (`FOR UPDATE SKIP
 *   LOCKED`).
 * - `pos_kernel` may only read and delete idempotency records and inbound events, and `FOR UPDATE`
 *   needs `UPDATE`, so those purges delete without skipping. Requests never lock an expired record
 *   (claims insert with `ON CONFLICT DO NOTHING` and complete only their own placeholder) and no
 *   one updates a settled inbound row, so only an operator's lock can stand in their way: the batch
 *   gives up after the kernel's 2 s lock timeout and the run stops.
 * - The inbound purge keeps the highest-revision `PROCESSED` row per `(tenant_id, consumer_key,
 *   ordering_key)`, so `REVISION_MONOTONIC` guards survive retention, and deletes a
 *   `DEAD_LETTERED` row once its dead-letter item has been closed for 30 days. A closed item
 *   outlives its inbound row: items are kept 90 days.
 */

/** S02-DR-045. */
export const PURGE_BATCH_SIZE = 5_000;
/** Bounds one run (1,000,000 rows at the default batch size); the next run continues. */
export const DEFAULT_PURGE_MAX_BATCHES = 200;
/** `PUBLISHED` outbox rows are kept 7 days after `published_at` (S02-DR-097, R1). */
export const OUTBOX_RETENTION_MS = 7 * 24 * 60 * 60 * 1000;
const DAY_MS = 24 * 60 * 60 * 1000;
/**
 * Settled inbound rows are kept 30 days after `processed_at`, dead-lettered ones 30 days after their
 * item was resolved or discarded (S02-DR-098).
 */
export const INBOUND_RETENTION_MS = INBOUND_RETENTION_DAYS * DAY_MS;
/** `RESOLVED` and `DISCARDED` dead-letter items are kept 90 days after `resolved_at`. */
export const DEAD_LETTER_RETENTION_MS = 90 * DAY_MS;
/** Per batch; a batch is one indexed delete of at most {@link PURGE_BATCH_SIZE} rows. */
export const PURGE_STATEMENT_TIMEOUT_MS = 30_000;

/** `lock_timeout` expired. */
const LOCK_NOT_AVAILABLE = '55P03';

export const PURGE_TARGETS = [
  'idempotency_records',
  'outbox_events',
  'inbound_events',
  'dead_letter_items',
] as const;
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
  // Settled rows but the last processed revision per ordering key; dead-lettered rows whose item
  // closed. `RECEIVED`, `PROCESSING`, `FAILED` and rows of open items are never purged.
  inbound_events: {
    statement: `
      DELETE FROM kernel.inbound_events AS i
       USING (SELECT due.id FROM (
                (SELECT e.id FROM kernel.inbound_events e
                  WHERE e.status IN ('PROCESSED', 'IGNORED_DUPLICATE', 'IGNORED_STALE')
                    AND e.processed_at < $1::timestamptz
                    AND (e.status <> 'PROCESSED' OR e.ordering_key IS NULL OR EXISTS (
                          SELECT 1 FROM kernel.inbound_events later
                           WHERE later.tenant_id = e.tenant_id
                             AND later.consumer_key = e.consumer_key
                             AND later.ordering_key = e.ordering_key
                             AND later.status = 'PROCESSED'
                             AND (later.ordering_revision, later.id) > (e.ordering_revision, e.id)))
                  ORDER BY e.processed_at
                  LIMIT $2)
                UNION ALL
                (SELECT e.id FROM kernel.dead_letter_items d
                   JOIN kernel.inbound_events e
                     ON e.id = d.inbound_event_id AND e.tenant_id = d.tenant_id
                    AND e.dlq_item_id = d.id
                  WHERE d.source_kind = 'INBOUND_EVENT' AND d.status IN ('RESOLVED', 'DISCARDED')
                    AND d.resolved_at < $1::timestamptz AND e.status = 'DEAD_LETTERED'
                  ORDER BY d.resolved_at
                  LIMIT $2)) AS due
              LIMIT $2) AS expired
       WHERE i.id = expired.id`,
    cutoff: (now) => now - INBOUND_RETENTION_MS,
    lockKey: '7253110013',
  },
  // `OPEN` and `REPLAYING` items are never purged.
  dead_letter_items: {
    statement: `
      DELETE FROM kernel.dead_letter_items AS d
       USING (SELECT id FROM kernel.dead_letter_items
               WHERE status IN ('RESOLVED', 'DISCARDED') AND resolved_at < $1::timestamptz
               ORDER BY resolved_at
               LIMIT $2
                 FOR UPDATE SKIP LOCKED) AS closed
       WHERE d.id = closed.id`,
    cutoff: (now) => now - DEAD_LETTER_RETENTION_MS,
    lockKey: '7253110014',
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
