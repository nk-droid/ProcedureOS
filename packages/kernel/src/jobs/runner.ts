import { randomBytes } from 'node:crypto';
import { EventEmitter } from 'node:events';
import { formatInstant } from '@procedureos/contracts';
import type { IdGenerator, Instant } from '@procedureos/contracts';
import { Logger, makeWorkerUtils, run } from 'graphile-worker';
import type { Runner, Task, TaskList, WorkerEvents, WorkerUtils } from 'graphile-worker';
import type pg from 'pg';
import { createKernelPool, runnerId } from '../db/pools.js';
import type { PoolsConfig } from '../db/pools.js';
import { KernelInvariantError } from '../errors/invariant.js';
import { cronTickEnvelope, graphileCronItems, missedCronTicks } from './cron.js';
import type { CronDefinition, CronRegistry, CronTick } from './cron.js';
import type { AnyTaskDefinition, TaskRegistry } from './define-task.js';
import { wrapTask } from './task-wrapper.js';
import type { TaskWrapperDeps } from './task-wrapper.js';

/**
 * The worker role's Graphile Worker runner (S02-DR-091; runtime settings DL-006). It runs every
 * registered task through the task wrapper on a dedicated `pos_kernel` pool, the owner of
 * `graphile_worker` (PRG-DEC-01), and the registered cron items (S02-DR-090).
 *
 * `completeJobBatchDelay: 0` makes `stop()` wait for the last completions (SPK-04 Q07), and
 * `failJobBatchDelay: 0` likewise for the jobs aborted at the end of the shutdown grace, so they
 * are released before the pool closes instead of staying locked until the sweeper (S02-DR-092). A
 * periodic `GC_JOB_QUEUES` cleanup removes drained named queues (SPK-04 Q12).
 *
 * The runner's ID (`pos-worker-<instance>-<token>`) is both its sessions' `application_name` and
 * the `locked_by` of its jobs, which is how the crash-recovery sweeper tells a dead runner's locks
 * from a live one's (S02-DR-093). Graphile Worker 0.18 locks jobs with its worker pool's random ID
 * and has no option to set it; the runner assigns it when Graphile announces the pool
 * (`pool:create`), before any worker fetches a job, and refuses to start if that did not take.
 */

/** S02-DR-091. */
export const DEFAULT_WORKER_CONCURRENCY = 8;
/** Polling for delayed jobs; new jobs arrive by `LISTEN`. Keeps pickup ≤ 2 s at idle (S02-DR-089). */
export const DEFAULT_POLL_INTERVAL_MS = 1_000;
export const DEFAULT_QUEUE_GC_INTERVAL_MS = 600_000;
/** Graphile's default: how long `stop()` waits before aborting running jobs. */
export const DEFAULT_SHUTDOWN_ABORT_TIMEOUT_MS = 5_000;

/** Ticks of a cron item that were due while no worker ran and will not run (backfill 0). */
export type CronSkip = {
  readonly key: string;
  readonly task: string;
  readonly missed: number;
  /** The item's last tick, or when it became known if it never ran. */
  readonly since: Instant;
};

/** This instance offered a tick's jobs to the database; at most one instance's offer adds them. */
export type CronOffer = { readonly keys: readonly string[]; readonly scheduledFor: Instant };

/** Cron telemetry (S02 design §8): `cron.tick` logs and `pos_cron_executions_total`. */
export type CronHooks = {
  /** A tick's job starts (its first physical attempt, or a re-run after a crash). */
  readonly onTick?: (tick: CronTick) => void;
  /** At start, per cron item with ticks that no worker ran. */
  readonly onSkipped?: (skip: CronSkip) => void;
  readonly onOffered?: (offer: CronOffer) => void;
};

export type JobRunnerOptions = TaskWrapperDeps & {
  /** Connection settings; the runner opens its own `pos_kernel` pool. */
  readonly pools: PoolsConfig;
  /** Sealed; the same registry as the scheduler's. */
  readonly tasks: TaskRegistry;
  /** Sealed; every cron's task is a `PLATFORM` task in `tasks`. */
  readonly crons?: CronRegistry;
  /** Correlation IDs of cron ticks; required with cron items. */
  readonly ids?: IdGenerator;
  readonly cronHooks?: CronHooks;
  readonly concurrency?: number;
  readonly pollIntervalMs?: number;
  /** How often drained named queues are removed; 0 turns the cleanup off. */
  readonly queueGcIntervalMs?: number;
  /** After `stop()`, running jobs are aborted (and retried later) once this has passed. */
  readonly shutdownAbortTimeoutMs?: number;
  /** Graphile's own warnings and errors; messages never contain task payloads or handler errors. */
  readonly onRunnerLog?: (level: 'error' | 'warning', message: string) => void;
  readonly onPoolError?: (error: Error) => void;
};

export type JobRunnerState = 'idle' | 'starting' | 'running' | 'stopping' | 'stopped';

type Started = {
  readonly pool: pg.Pool;
  readonly runner: Runner;
  readonly utils: WorkerUtils;
  readonly gc: NodeJS.Timeout | undefined;
};

export class JobRunner {
  readonly #options: JobRunnerOptions;
  #state: JobRunnerState = 'idle';
  #started: Started | undefined;
  #id: string | undefined;

  constructor(options: JobRunnerOptions) {
    this.#options = options;
  }

  get state(): JobRunnerState {
    return this.#state;
  }

  /**
   * The runner's ID once started: the `application_name` of its sessions and the `locked_by` of
   * the jobs it runs.
   */
  get id(): string | undefined {
    return this.#id;
  }

  /** Starts fetching jobs and running cron items; resolves once the runner is listening. Callable once. */
  async start(): Promise<void> {
    const options = this.#options;
    if (this.#state !== 'idle') {
      throw new KernelInvariantError('jobs.runner_restarted', 'a job runner starts once');
    }
    if (!options.tasks.sealed) {
      throw new KernelInvariantError('jobs.registry_open', 'seal the task registry first');
    }
    const crons = options.crons?.definitions() ?? [];
    if (options.crons !== undefined) {
      if (!options.crons.sealed) {
        throw new KernelInvariantError('jobs.crons_open', 'seal the cron registry first');
      }
      options.crons.checkTasks(options.tasks);
    }
    const ids = options.ids;
    if (crons.length > 0 && ids === undefined) {
      throw new KernelInvariantError('jobs.cron_ids', 'cron items need an IdGenerator');
    }
    const concurrency = options.concurrency ?? DEFAULT_WORKER_CONCURRENCY;
    if (!Number.isInteger(concurrency) || concurrency < 1) {
      throw new KernelInvariantError('jobs.invalid_concurrency', 'concurrency must be positive');
    }
    this.#state = 'starting';
    const id = runnerId(options.pools.POS_INSTANCE_ID, randomBytes(6).toString('hex'));
    this.#id = id;
    // One connection per running job plus Graphile's LISTEN and completion batching.
    const pool = createKernelPool(
      options.pools,
      concurrency + 2,
      (error) => {
        options.onPoolError?.(error);
      },
      id,
    );
    const logger = new Logger(() => (level, message) => {
      if (level === 'error' || level === 'warning') options.onRunnerLog?.(level, message);
    });
    const events = new EventEmitter() as WorkerEvents;
    const adoption = { adopted: false };
    events.on('pool:create', ({ workerPool }) => {
      workerPool.id = id;
      adoption.adopted = workerPool.id === id;
    });
    events.on('cron:scheduled', ({ timestamp, jobsAndIdentifiers }) => {
      const offer: CronOffer = {
        keys: jobsAndIdentifiers.map((job) => job.identifier),
        scheduledFor: formatInstant(new Date(timestamp)),
      };
      safely(() => options.cronHooks?.onOffered?.(offer));
    });
    try {
      const cronTasks = new Set(crons.map((cron) => cron.task));
      const taskList: TaskList = {};
      for (const definition of options.tasks.definitions()) {
        const task = wrapTask(definition, options);
        taskList[definition.key] =
          ids !== undefined && cronTasks.has(definition.key)
            ? cronAware(task, definition, ids, options.cronHooks)
            : task;
      }
      if (crons.length > 0) await this.#reportMissedTicks(pool, crons);
      const runner = await run({
        pgPool: pool,
        concurrency,
        noHandleSignals: true,
        pollInterval: options.pollIntervalMs ?? DEFAULT_POLL_INTERVAL_MS,
        // runAt and retry delays come from the kernel Clock (S02-DR-113).
        useNodeTime: true,
        gracefulShutdownAbortTimeout:
          options.shutdownAbortTimeoutMs ?? DEFAULT_SHUTDOWN_ABORT_TIMEOUT_MS,
        logger,
        events,
        taskList,
        ...(options.crons === undefined
          ? {}
          : { parsedCronItems: graphileCronItems(options.crons) }),
        preset: { worker: { completeJobBatchDelay: 0, failJobBatchDelay: 0 } },
      });
      if (!adoption.adopted) {
        await runner.stop();
        throw new KernelInvariantError(
          'jobs.runner_id_not_adopted',
          'graphile-worker did not take the runner ID; the sweeper could not tell it is alive',
        );
      }
      const utils = await makeWorkerUtils({ pgPool: pool, logger });
      const interval = options.queueGcIntervalMs ?? DEFAULT_QUEUE_GC_INTERVAL_MS;
      const gc =
        interval > 0
          ? setInterval(() => {
              utils.cleanup({ tasks: ['GC_JOB_QUEUES'] }).catch(() => {
                options.onRunnerLog?.('warning', 'GC_JOB_QUEUES cleanup failed');
              });
            }, interval)
          : undefined;
      gc?.unref();
      this.#started = { pool, runner, utils, gc };
      this.#state = 'running';
    } catch (error) {
      this.#state = 'stopped';
      await pool.end().catch(() => undefined);
      throw error;
    }
  }

  /**
   * Stops fetching, waits for running jobs (aborting them after `shutdownAbortTimeoutMs`, which
   * releases them for a later retry), flushes their completions and failures and closes the pool.
   */
  async stop(): Promise<void> {
    const started = this.#started;
    if (started === undefined || this.#state !== 'running') {
      if (this.#state === 'idle') this.#state = 'stopped';
      return;
    }
    this.#state = 'stopping';
    clearInterval(started.gc);
    try {
      await started.runner.stop();
      await started.utils.release();
    } finally {
      await started.pool.end();
      this.#state = 'stopped';
    }
  }

  /** Removes drained named queues now (DL-006); the runner also does so periodically. */
  async collectQueues(): Promise<void> {
    if (this.#started === undefined) {
      throw new KernelInvariantError('jobs.runner_not_started', 'the job runner is not running');
    }
    await this.#started.utils.cleanup({ tasks: ['GC_JOB_QUEUES'] });
  }

  /**
   * Reports ticks that no worker ran and Graphile will not backfill (S02-DR-090 edge case: a tick
   * missed while every worker was down is skipped, and logged). Best effort: a failure to read the
   * bookkeeping never stops the runner.
   */
  async #reportMissedTicks(pool: pg.Pool, crons: readonly CronDefinition[]): Promise<void> {
    const { cronHooks, clock, onRunnerLog } = this.#options;
    if (cronHooks?.onSkipped === undefined) return;
    try {
      const { rows } = await pool.query<{
        identifier: string;
        known_since: Date;
        last_execution: Date | null;
      }>(
        `SELECT identifier, known_since, last_execution
           FROM graphile_worker._private_known_crontabs
          WHERE identifier = ANY ($1::text[])`,
        [crons.map((cron) => cron.key)],
      );
      const start = new Date(Date.parse(clock.now()));
      for (const row of rows) {
        const cron = crons.find((candidate) => candidate.key === row.identifier);
        if (cron === undefined) continue;
        const since = row.last_execution ?? row.known_since;
        const missed = missedCronTicks(cron, since, start);
        if (missed === 0) continue;
        const skip: CronSkip = {
          key: cron.key,
          task: cron.task,
          missed,
          since: formatInstant(since),
        };
        safely(() => cronHooks.onSkipped?.(skip));
      }
    } catch {
      onRunnerLog?.('warning', 'missed cron ticks could not be read');
    }
  }
}

/** Runs a cron tick's job as the logical job of its tick (see {@link cronTickEnvelope}). */
function cronAware(
  task: Task,
  definition: AnyTaskDefinition,
  ids: IdGenerator,
  hooks: CronHooks | undefined,
): Task {
  return (payload, helpers) => {
    const converted = cronTickEnvelope(payload, definition, ids);
    if (converted === null) return task(payload, helpers);
    safely(() => hooks?.onTick?.(converted.tick));
    return task(converted.envelope, helpers);
  };
}

/** Telemetry must never fail the runner. */
function safely(fn: () => void): void {
  try {
    fn();
  } catch {
    // Ignored: hooks only observe.
  }
}
