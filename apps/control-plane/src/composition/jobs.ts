import { recordJobFinished, recordJobStarted } from '@procedureos/kernel';
import type { JobAttempt, JobAttemptResult, JobHooks } from '@procedureos/kernel';
import type { MetricRecorder } from '../kernel/metrics.js';
import type { TelemetryLogger } from './tenancy.js';

/** The pino levels the job telemetry writes; messages are literal event names. */
export type JobLogger = TelemetryLogger & {
  debug(fields: object, event: string): void;
  error(fields: object, event: string): void;
};

export type JobTelemetry = JobHooks & {
  /** Graphile Worker's own warnings and errors (connection loss, failed completions). */
  readonly onRunnerLog: (level: 'error' | 'warning', message: string) => void;
};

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
  ...(result.dlqId === undefined ? {} : { dlqId: result.dlqId }),
});

/** S02 job metrics and logs (S02 design §8.1, §8.2). */
export function jobTelemetry(
  metrics: MetricRecorder,
  logger: JobLogger,
  onInvariant: (invariant: string) => void,
): JobTelemetry {
  return {
    onAttemptStarted: (attempt) => {
      metrics.record((m) => {
        recordJobStarted(m, attempt);
      });
      logger.debug({ ...attemptFields(attempt) }, 'job.started');
    },
    onAttemptFinished: (result) => {
      metrics.record((m) => {
        recordJobFinished(m, result);
      });
      switch (result.outcome) {
        case 'SUCCEEDED':
          logger.info({ ...resultFields(result) }, 'job.succeeded');
          return;
        case 'RETRY_SCHEDULED':
          logger.info({ ...resultFields(result) }, 'job.retry_scheduled');
          return;
        case 'PHYSICAL_RETRY':
          // The hand-off failed or the worker is stopping: Graphile retries the attempt.
          logger.warn({ ...resultFields(result) }, 'job.retry_scheduled');
          return;
        case 'DEAD_LETTERED':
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
