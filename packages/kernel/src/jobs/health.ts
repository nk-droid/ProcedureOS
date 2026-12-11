import { formatInstant } from '@procedureos/contracts';
import type { BackgroundJobHealth, Instant, Tx } from '@procedureos/contracts';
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
