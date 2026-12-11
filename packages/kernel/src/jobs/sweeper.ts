import { formatInstant } from '@procedureos/contracts';
import type { Clock } from '@procedureos/contracts';
import { RUNNER_ID_PREFIX } from '../db/pools.js';
import { txClient, withKernelTx } from '../db/tx.js';
import type { Database } from '../db/tx.js';
import { KernelInvariantError } from '../errors/invariant.js';

/**
 * Crash-recovery sweeper (S02 design §5.12; S02-DR-093, NFR-REL-001). A worker that dies mid-job
 * leaves its jobs locked: Graphile only resets such locks after 4 hours (SPK-04 Q08). The sweeper
 * finds locks older than 60 s whose runner has no session left in `pg_stat_activity` (a runner's
 * ID is its sessions' `application_name`, see `runnerId`) and releases them with
 * `graphile_worker.force_unlock_workers`; Graphile then retries the jobs, and the task wrapper's
 * idempotent handlers absorb the re-run. Run every minute by the `kernel.workers.sweep` cron, it
 * recovers a crashed worker's jobs within 2 minutes.
 *
 * It runs as `pos_kernel`, which owns `graphile_worker` (PRG-DEC-01). `application_name` and
 * `datname` of every session are visible to any role in `pg_stat_activity` (only the activity
 * columns are hidden), and runners connect as `pos_kernel` anyway. Only locks carrying the kernel's
 * runner prefix are considered: a lock taken by anything else is left to Graphile.
 *
 * A runner whose every session is gone but whose process lives (a network partition) looks dead
 * too; its jobs then run twice, which idempotent handlers tolerate (S02-DR-093). A host that dies
 * without closing its connections keeps its sessions until the server's TCP keepalive drops them,
 * which delays recovery past 2 minutes unless keepalives are shorter [VERIFY: SPK-04].
 */

/** Locks younger than this are never released (S02-DR-093). */
export const DEFAULT_STALE_LOCK_MS = 60_000;

export type WorkerSweeperOptions = {
  readonly db: Database;
  readonly clock: Clock;
  /** Default 60 s; tests shorten it. */
  readonly staleAfterMs?: number;
};

export type SweepResult = {
  /** Runners whose locks were released. */
  readonly runnerIds: readonly string[];
  /** Jobs they held, now available again. */
  readonly recoveredJobs: number;
};

const DEAD_RUNNERS = `
  WITH stale AS (
    SELECT locked_by FROM graphile_worker._private_jobs
     WHERE locked_by LIKE $1 AND locked_at < $2::timestamptz
    UNION
    SELECT locked_by FROM graphile_worker._private_job_queues
     WHERE locked_by LIKE $1 AND locked_at < $2::timestamptz
  )
  SELECT stale.locked_by AS runner_id FROM stale
   WHERE NOT EXISTS (
     SELECT 1 FROM pg_catalog.pg_stat_activity AS a
      WHERE a.datname = current_database() AND a.application_name = stale.locked_by)
   ORDER BY 1`;

/** Locks the dead runners' jobs so the count matches what is released. */
const HELD_JOBS = `
  SELECT count(*)::int AS jobs FROM (
    SELECT id FROM graphile_worker._private_jobs WHERE locked_by = ANY ($1::text[]) FOR UPDATE
  ) AS held`;

export class WorkerSweeper {
  readonly #db: Database;
  readonly #clock: Clock;
  readonly #staleAfterMs: number;

  constructor(options: WorkerSweeperOptions) {
    const staleAfterMs = options.staleAfterMs ?? DEFAULT_STALE_LOCK_MS;
    if (!Number.isInteger(staleAfterMs) || staleAfterMs < 0) {
      throw new KernelInvariantError(
        'jobs.invalid_stale_after',
        'staleAfterMs must be a non-negative integer',
      );
    }
    this.#db = options.db;
    this.#clock = options.clock;
    this.#staleAfterMs = staleAfterMs;
  }

  /**
   * Releases the locks of runners with no live session (one kernel transaction). A database with
   * no stale locks, or with no workers at all, is a no-op.
   */
  async sweep(signal?: AbortSignal): Promise<SweepResult> {
    // `locked_at` is the locking runner's clock (useNodeTime), so the cutoff is the kernel's too.
    const cutoff = formatInstant(new Date(Date.parse(this.#clock.now()) - this.#staleAfterMs));
    return withKernelTx(
      this.#db,
      async (tx) => {
        const client = txClient(tx);
        const dead = await client.query<{ runner_id: string }>(DEAD_RUNNERS, [
          `${RUNNER_ID_PREFIX}%`,
          cutoff,
        ]);
        const runnerIds = dead.rows.map((row) => row.runner_id);
        if (runnerIds.length === 0) return { runnerIds, recoveredJobs: 0 };
        const held = await client.query<{ jobs: number }>(HELD_JOBS, [runnerIds]);
        await client.query('SELECT graphile_worker.force_unlock_workers($1::text[])', [runnerIds]);
        return { runnerIds, recoveredJobs: held.rows[0]?.jobs ?? 0 };
      },
      signal === undefined ? {} : { signal },
    );
  }
}
