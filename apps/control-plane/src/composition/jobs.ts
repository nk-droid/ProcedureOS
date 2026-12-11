import { KernelInvariantError } from '@procedureos/kernel';
import type { DeadLetterSink, JobAttempt, JobAttemptResult, JobHooks } from '@procedureos/kernel';
import { Counter, Histogram } from 'prom-client';
import type { Registry } from 'prom-client';
import type { TelemetryLogger } from './tenancy.js';

/**
 * Interim dead-letter sink until T02-035 (`dead_letter_items`): the hand-off fails, so Graphile
 * retries the last attempt physically and then keeps the job as permanently failed, where the
 * T02-035 migration can pick it up. No task is registered yet.
 */
export const NO_DEAD_LETTERS_YET: DeadLetterSink = {
  deadLetter: () =>
    Promise.reject(
      new KernelInvariantError('composition.no_dead_letters', 'no DeadLetterSink is bound'),
    ),
  // Without items there are no replays to resolve.
  resolveReplay: () => Promise.resolve(null),
};

/** The pino levels the job telemetry writes; messages are literal event names. */
export type JobLogger = TelemetryLogger & {
  debug(fields: object, event: string): void;
  error(fields: object, event: string): void;
};

export type JobTelemetry = JobHooks & {
  /** Graphile Worker's own warnings and errors (connection loss, failed completions). */
  readonly onRunnerLog: (level: 'error' | 'warning', message: string) => void;
};

const SECONDS_BUCKETS = [0.01, 0.05, 0.1, 0.25, 0.5, 1, 2, 5, 10, 30, 60, 300];

/** The allow-listed log fields of an attempt (S02 design §8.1). */
const attemptFields = (attempt: JobAttempt) => ({
  task: attempt.task,
  jobId: attempt.jobId,
  jobKey: attempt.jobKey,
  queue: attempt.queue,
  tenantId: attempt.tenantId,
  correlationId: attempt.correlationId,
  attempt: attempt.attempt,
  maxAttempts: attempt.maxAttempts,
});

const resultFields = (result: JobAttemptResult) => ({
  ...attemptFields(result),
  result: result.outcome,
  durationMs: result.durationMs,
  ...(result.errorCode === undefined ? {} : { code: result.errorCode }),
  ...(result.errorClass === undefined ? {} : { reason: result.errorClass }),
});

/** S02 job metrics and logs (S02 design §8.1, §8.2). */
export function jobTelemetry(
  metrics: Registry,
  logger: JobLogger,
  onInvariant: (invariant: string) => void,
): JobTelemetry {
  const jobs = new Counter({
    name: 'pos_jobs_total',
    help: 'Job attempts, by task and result.',
    labelNames: ['task', 'result'],
    registers: [metrics],
  });
  const duration = new Histogram({
    name: 'pos_job_duration_seconds',
    help: 'Job attempt duration, by task.',
    labelNames: ['task'],
    buckets: SECONDS_BUCKETS,
    registers: [metrics],
  });
  const pickupDelay = new Histogram({
    name: 'pos_job_pickup_delay_seconds',
    help: 'Time from a job becoming due to its attempt starting, by task.',
    labelNames: ['task'],
    buckets: SECONDS_BUCKETS,
    registers: [metrics],
  });
  const retried = new Counter({
    name: 'pos_jobs_retried_total',
    help: 'Job retries scheduled, by task.',
    labelNames: ['task'],
    registers: [metrics],
  });
  const deadLettered = new Counter({
    name: 'pos_jobs_dead_lettered_total',
    help: 'Jobs handed to the dead-letter queue, by task.',
    labelNames: ['task'],
    registers: [metrics],
  });

  return {
    onAttemptStarted: (attempt) => {
      pickupDelay.observe({ task: attempt.task }, attempt.pickupDelayMs / 1000);
      logger.debug({ ...attemptFields(attempt) }, 'job.started');
    },
    onAttemptFinished: (result) => {
      const { task } = result;
      jobs.inc({ task, result: result.outcome });
      duration.observe({ task }, result.durationMs / 1000);
      switch (result.outcome) {
        case 'SUCCEEDED':
          logger.info({ ...resultFields(result) }, 'job.succeeded');
          return;
        case 'RETRY_SCHEDULED':
          retried.inc({ task });
          logger.info({ ...resultFields(result) }, 'job.retry_scheduled');
          return;
        case 'PHYSICAL_RETRY':
          // The hand-off failed or the worker is stopping: Graphile retries the attempt.
          logger.warn({ ...resultFields(result) }, 'job.retry_scheduled');
          return;
        case 'DEAD_LETTERED':
          deadLettered.inc({ task });
          logger.warn({ ...resultFields(result) }, 'job.dead_lettered');
      }
    },
    onInvariant,
    onRunnerLog: (level, message) => {
      // The first line only: Graphile appends stacks, which are not logged in production.
      const reason = message.split('\n', 1)[0] ?? '';
      if (level === 'error') logger.error({ reason }, 'worker.runner_error');
      else logger.warn({ reason }, 'worker.runner_warning');
    },
  };
}
