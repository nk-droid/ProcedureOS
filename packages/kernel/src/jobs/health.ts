import { EVENT_FAILURE_KINDS, formatInstant } from '@procedureos/contracts';
import type {
  BackgroundJobHealth,
  DeadLetterStatus,
  EventFailureKind,
  Instant,
  PrefixedId,
  Tx,
} from '@procedureos/contracts';
import { txClient, txTenant } from '../db/tx.js';

/**
 * The transaction tenant's background work (`getBackgroundJobHealth`, S02 design §4.4; ADM-007):
 * its Graphile jobs through `kernel.tenant_job_health()` (a `pos_kernel` read filtered by the
 * jobs' `__pos.tenantId`, the one tenant predicate without RLS), its `PENDING` outbox rows and its
 * dead-letter items under RLS. Counts and ages only.
 */

const DAY_MS = 24 * 60 * 60 * 1000;

const JOBS = `SELECT pending::text, running::text, failed_last_24h::text, oldest_due_at
                FROM kernel.tenant_job_health()`;

const OUTBOX = `SELECT count(*)::text AS pending, min(created_at) AS oldest
                  FROM kernel.outbox_events WHERE tenant_id = $1 AND status = 'PENDING'`;

/** Items of failed jobs count as jobs that failed for good; fan-outs are not jobs. */
const DEAD_LETTERS = `
  SELECT count(*) FILTER (WHERE status = 'OPEN')::text AS open,
         count(*) FILTER (WHERE status = 'REPLAYING')::text AS replaying,
         count(*) FILTER (WHERE source_kind <> 'OUTBOX_FANOUT'
                            AND last_failed_at >= $2::timestamptz)::text AS failed
    FROM kernel.dead_letter_items WHERE tenant_id = $1`;

/** Whole seconds from `since` to `now`; `null` when nothing waits. */
function ageSeconds(now: Instant, since: Date | null): number | null {
  if (since === null) return null;
  return Math.max(0, Math.floor((Date.parse(now) - since.getTime()) / 1000));
}

/** Measured at `now`, the query's clock reading. */
export async function backgroundJobHealth(tx: Tx, now: Instant): Promise<BackgroundJobHealth> {
  const client = txClient(tx);
  const tenantId = txTenant(tx);
  const jobs = await client.query<{
    pending: string;
    running: string;
    failed_last_24h: string;
    oldest_due_at: Date | null;
  }>(JOBS);
  const outbox = await client.query<{ pending: string; oldest: Date | null }>(OUTBOX, [tenantId]);
  const items = await client.query<{ open: string; replaying: string; failed: string }>(
    DEAD_LETTERS,
    [tenantId, formatInstant(new Date(Date.parse(now) - DAY_MS))],
  );
  const job = jobs.rows[0];
  const pending = outbox.rows[0];
  const item = items.rows[0];
  return {
    jobs: {
      pending: Number(job?.pending ?? 0),
      running: Number(job?.running ?? 0),
      failedLast24h: Number(job?.failed_last_24h ?? 0) + Number(item?.failed ?? 0),
      oldestPendingAgeSeconds: ageSeconds(now, job?.oldest_due_at ?? null),
    },
    outbox: {
      pending: Number(pending?.pending ?? 0),
      oldestPendingAgeSeconds: ageSeconds(now, pending?.oldest ?? null),
    },
    deadLetters: { open: Number(item?.open ?? 0), replaying: Number(item?.replaying ?? 0) },
    measuredAt: now,
  };
}

/** One event whose processing failed for good: its dead-letter item, IDs and codes only. */
export type EventProcessingFailure = {
  readonly deadLetterId: PrefixedId<'dlq'>;
  readonly kind: EventFailureKind;
  /** The outbox event (`obx_`) of a delivery or fan-out, or the inbound event (`ibe_`). */
  readonly eventId: PrefixedId<'obx'> | PrefixedId<'ibe'>;
  readonly task: string;
  readonly consumerKey?: string;
  readonly code: string;
  readonly status: DeadLetterStatus;
  readonly at: Instant;
};

export type EventProcessingFailures = {
  /** Items whose latest failure is at most 24 hours before `now`, whatever their status now. */
  readonly last24hCount: number;
  /** The newest of them by their latest failure. */
  readonly latest: readonly EventProcessingFailure[];
};

/** The window count is taken before `LIMIT`, so it covers every matching item. */
const EVENT_FAILURES = `
  SELECT id, source_kind, coalesce(outbox_event_id, inbound_event_id) AS event_id, task,
         consumer_key, last_error_code, status, last_failed_at, count(*) OVER ()::text AS total
    FROM kernel.dead_letter_items
   WHERE tenant_id = $1 AND source_kind = ANY($2::text[]) AND last_failed_at >= $3::timestamptz
   ORDER BY last_failed_at DESC, id DESC
   LIMIT $4`;

/**
 * The transaction tenant's event-processing failures in the 24 hours before `now` (ADM-007): the
 * dead-letter items of event deliveries, outbox fan-outs and inbound events, under RLS, the newest
 * `limit` (at least 1) of them listed. Payloads never leave the table.
 */
export async function eventProcessingFailures(
  tx: Tx,
  now: Instant,
  limit: number,
): Promise<EventProcessingFailures> {
  const { rows } = await txClient(tx).query<{
    id: PrefixedId<'dlq'>;
    source_kind: EventFailureKind;
    event_id: PrefixedId<'obx'> | PrefixedId<'ibe'>;
    task: string;
    consumer_key: string | null;
    last_error_code: string;
    status: DeadLetterStatus;
    last_failed_at: Date;
    total: string;
  }>(EVENT_FAILURES, [
    txTenant(tx),
    [...EVENT_FAILURE_KINDS],
    formatInstant(new Date(Date.parse(now) - DAY_MS)),
    Math.max(1, limit),
  ]);
  return {
    last24hCount: Number(rows[0]?.total ?? 0),
    latest: rows.map((row) => ({
      deadLetterId: row.id,
      kind: row.source_kind,
      eventId: row.event_id,
      task: row.task,
      ...(row.consumer_key === null ? {} : { consumerKey: row.consumer_key }),
      code: row.last_error_code,
      status: row.status,
      at: formatInstant(row.last_failed_at),
    })),
  };
}
