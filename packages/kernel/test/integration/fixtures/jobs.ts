import type { Tx } from '@procedureos/contracts';
import { AuditPayloadRegistry } from '../../../src/audit/payload-registry.js';
import { KernelAuditWriter } from '../../../src/audit/writer.js';
import { SystemClock } from '../../../src/clock/system-clock.js';
import { Secret } from '../../../src/config/secret.js';
import type { PoolsConfig } from '../../../src/db/pools.js';
import { Database } from '../../../src/db/tx.js';
import { UlidGenerator } from '../../../src/ids/ulid-generator.js';
import type { DeadLetterItem, TaskRegistry } from '../../../src/jobs/define-task.js';
import { JobRunner } from '../../../src/jobs/runner.js';
import type { JobRunnerOptions } from '../../../src/jobs/runner.js';
import { KernelJobScheduler } from '../../../src/jobs/scheduler.js';
import type {
  DeadLetterRecord,
  DeadLetterSink,
  JobAttempt,
  JobAttemptResult,
  ResolvedDeadLetter,
} from '../../../src/jobs/task-wrapper.js';
import type { TestPostgres } from '../../../src/testing/postgres.js';

/** Shared set-up for the job runner tests (T02-033, T02-034). */
export const ids = new UlidGenerator();
export const clock = new SystemClock();

export const poolsConfig = (
  postgres: TestPostgres,
  overrides: Partial<PoolsConfig> = {},
): PoolsConfig => ({
  POS_ROLE: 'worker',
  POS_INSTANCE_ID: 'jobs-test',
  DATABASE_URL_APP: new Secret(postgres.url('pos_app')),
  DATABASE_URL_KERNEL: new Secret(postgres.url('pos_kernel')),
  DB_POOL_APP_MAX: 4,
  DB_POOL_KERNEL_MAX: 2,
  DB_SSL_MODE: 'disable',
  ...overrides,
});

/** Records dead-letter hand-offs; `DeadLetterStore` stores them (dlq.test.ts). */
export class RecordingDeadLetters implements DeadLetterSink {
  readonly items: DeadLetterItem[] = [];

  deadLetter(_tx: Tx, item: DeadLetterItem): Promise<DeadLetterRecord> {
    this.items.push(item);
    return Promise.resolve({ dlqId: ids.next('dlq'), revision: 1, reopened: false });
  }

  findRecorded(): Promise<DeadLetterRecord | null> {
    return Promise.resolve(null);
  }

  resolveReplay(): Promise<ResolvedDeadLetter | null> {
    return Promise.resolve(null);
  }
}

/** Collects per-attempt telemetry from the runner hooks. */
export class AttemptLog {
  readonly started: JobAttempt[] = [];
  readonly finished: JobAttemptResult[] = [];
  readonly invariants: string[] = [];

  readonly hooks = {
    onAttemptStarted: (attempt: JobAttempt) => {
      this.started.push(attempt);
    },
    onAttemptFinished: (result: JobAttemptResult) => {
      this.finished.push(result);
    },
    onInvariant: (invariant: string) => {
      this.invariants.push(invariant);
    },
  };

  of(jobKey: string): JobAttemptResult[] {
    return this.finished.filter((result) => result.jobKey === jobKey);
  }
}

export type JobHarness = {
  readonly scheduler: KernelJobScheduler;
  readonly runner: JobRunner;
  readonly deadLetters: RecordingDeadLetters;
  readonly log: AttemptLog;
  readonly platformEvents: string[];
};

/** A started runner over `tasks` with recording hooks; stop it with `runner.stop()`. */
export async function startRunner(
  postgres: TestPostgres,
  db: Database,
  tasks: TaskRegistry,
  options: Partial<JobRunnerOptions> = {},
): Promise<JobHarness> {
  const deadLetters = new RecordingDeadLetters();
  const log = new AttemptLog();
  const platformEvents: string[] = [];
  const audit = new KernelAuditWriter({
    clock,
    ids,
    payloads: new AuditPayloadRegistry(),
    strictPayloads: true,
    onPlatformEvent: (action) => platformEvents.push(action),
  });
  const scheduler = options.scheduler ?? new KernelJobScheduler({ tasks, ids });
  const runner = new JobRunner({
    db,
    scheduler,
    audit,
    deadLetters,
    clock,
    environment: 'development',
    hooks: log.hooks,
    pools: poolsConfig(postgres),
    tasks,
    queueGcIntervalMs: 0,
    shutdownAbortTimeoutMs: 1_000,
    ...options,
  });
  await runner.start();
  return { scheduler, runner, deadLetters, log, platformEvents };
}

/** A kernel `Database` on `postgres` with its own pools. */
export function jobDatabase(postgres: TestPostgres, appMax = 4): Database {
  return new Database(poolsConfig(postgres, { POS_ROLE: 'worker', DB_POOL_APP_MAX: appMax }));
}

/** Resolves once `check` returns a value other than `undefined`; rejects after `timeoutMs`. */
export async function waitFor<T>(
  check: () => T | undefined | Promise<T | undefined>,
  timeoutMs = 10_000,
  what = 'condition',
): Promise<T> {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    const value = await check();
    if (value !== undefined) return value;
    if (Date.now() > deadline) throw new Error(`timed out waiting for ${what}`);
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
}

export const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
