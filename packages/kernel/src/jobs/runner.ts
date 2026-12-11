import { Logger, makeWorkerUtils, run } from 'graphile-worker';
import type { Runner, TaskList, WorkerUtils } from 'graphile-worker';
import type pg from 'pg';
import { createKernelPool } from '../db/pools.js';
import type { PoolsConfig } from '../db/pools.js';
import { KernelInvariantError } from '../errors/invariant.js';
import type { TaskRegistry } from './define-task.js';
import { wrapTask } from './task-wrapper.js';
import type { TaskWrapperDeps } from './task-wrapper.js';

/**
 * The worker role's Graphile Worker runner (S02-DR-091; runtime settings DL-006). It runs every
 * registered task through the task wrapper on a dedicated `pos_kernel` pool, the owner of
 * `graphile_worker` (PRG-DEC-01). `completeJobBatchDelay: 0` makes `stop()` wait for the last
 * completions (SPK-04 Q07), and a periodic `GC_JOB_QUEUES` cleanup removes drained named queues
 * (SPK-04 Q12). The crash-recovery sweeper and the full shutdown sequence are T02-037.
 */

/** S02-DR-091. */
export const DEFAULT_WORKER_CONCURRENCY = 8;
/** Polling for delayed jobs; new jobs arrive by `LISTEN`. Keeps pickup ≤ 2 s at idle (S02-DR-089). */
export const DEFAULT_POLL_INTERVAL_MS = 1_000;
export const DEFAULT_QUEUE_GC_INTERVAL_MS = 600_000;
/** Graphile's default: how long `stop()` waits before aborting running jobs. */
export const DEFAULT_SHUTDOWN_ABORT_TIMEOUT_MS = 5_000;

export type JobRunnerOptions = TaskWrapperDeps & {
  /** Connection settings; the runner opens its own `pos_kernel` pool. */
  readonly pools: PoolsConfig;
  /** Sealed; the same registry as the scheduler's. */
  readonly tasks: TaskRegistry;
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

  constructor(options: JobRunnerOptions) {
    this.#options = options;
  }

  get state(): JobRunnerState {
    return this.#state;
  }

  /** Starts fetching jobs; resolves once the runner is listening. Callable once. */
  async start(): Promise<void> {
    const options = this.#options;
    if (this.#state !== 'idle') {
      throw new KernelInvariantError('jobs.runner_restarted', 'a job runner starts once');
    }
    if (!options.tasks.sealed) {
      throw new KernelInvariantError('jobs.registry_open', 'seal the task registry first');
    }
    const concurrency = options.concurrency ?? DEFAULT_WORKER_CONCURRENCY;
    if (!Number.isInteger(concurrency) || concurrency < 1) {
      throw new KernelInvariantError('jobs.invalid_concurrency', 'concurrency must be positive');
    }
    this.#state = 'starting';
    // One connection per running job plus Graphile's LISTEN and completion batching.
    const pool = createKernelPool(options.pools, concurrency + 2, (error) => {
      options.onPoolError?.(error);
    });
    const logger = new Logger(() => (level, message) => {
      if (level === 'error' || level === 'warning') options.onRunnerLog?.(level, message);
    });
    try {
      const taskList: TaskList = {};
      for (const definition of options.tasks.definitions()) {
        taskList[definition.key] = wrapTask(definition, options);
      }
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
        taskList,
        preset: { worker: { completeJobBatchDelay: 0 } },
      });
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
   * Stops fetching, waits for running jobs (aborting them after `shutdownAbortTimeoutMs`), flushes
   * their completions and closes the pool.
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
}
