import type { Instant, Tx } from '@procedureos/contracts';
import { KernelInvariantError } from '@procedureos/kernel';
import type { JobAttempt } from '@procedureos/kernel';
import { Registry } from 'prom-client';
import { describe, expect, it } from 'vitest';
import { NO_DEAD_LETTERS_YET, jobTelemetry } from './jobs.js';

const attempt: JobAttempt = {
  task: 'runs.timer',
  jobId: '42',
  jobKey: 'timer:tmr_1',
  queue: null,
  tenantId: 'tnt_01JF0000000000000000000009',
  correlationId: 'cor_01JF0000000000000000000002',
  attempt: 2,
  maxAttempts: 10,
  pickupDelayMs: 1_500,
};

function setup() {
  const metrics = new Registry();
  const lines: { level: string; fields: object; event: string }[] = [];
  const invariants: string[] = [];
  const log = (level: string) => (fields: object, event: string) => {
    lines.push({ level, fields, event });
  };
  const logger = { debug: log('debug'), info: log('info'), warn: log('warn'), error: log('error') };
  const telemetry = jobTelemetry(metrics, logger, (invariant) => invariants.push(invariant));
  return { metrics, lines, invariants, telemetry };
}

const linesOf = async (metrics: Registry, prefix: string) =>
  (await metrics.metrics()).split('\n').filter((line) => line.startsWith(prefix));

describe('jobTelemetry (S02 design §8)', () => {
  it('counts attempts by result and times their pickup and duration', async () => {
    const { metrics, lines, telemetry } = setup();
    telemetry.onAttemptStarted?.(attempt);
    telemetry.onAttemptFinished?.({ ...attempt, outcome: 'SUCCEEDED', durationMs: 250 });
    telemetry.onAttemptFinished?.({
      ...attempt,
      outcome: 'RETRY_SCHEDULED',
      durationMs: 100,
      errorClass: 'TRANSIENT',
      errorCode: 'DEPENDENCY_UNAVAILABLE',
      retryDelayMs: 4_000,
    });
    telemetry.onAttemptFinished?.({
      ...attempt,
      outcome: 'DEAD_LETTERED',
      durationMs: 100,
      errorClass: 'PERMANENT',
      errorCode: 'PERMANENT:VALIDATION_FAILED',
    });
    telemetry.onAttemptFinished?.({
      ...attempt,
      outcome: 'PHYSICAL_RETRY',
      durationMs: 100,
      errorClass: 'CRASH',
      errorCode: 'WORKER_SHUTDOWN',
    });

    expect(await linesOf(metrics, 'pos_jobs_total{')).toEqual([
      'pos_jobs_total{task="runs.timer",result="SUCCEEDED"} 1',
      'pos_jobs_total{task="runs.timer",result="RETRY_SCHEDULED"} 1',
      'pos_jobs_total{task="runs.timer",result="DEAD_LETTERED"} 1',
      'pos_jobs_total{task="runs.timer",result="PHYSICAL_RETRY"} 1',
    ]);
    expect(await linesOf(metrics, 'pos_jobs_retried_total{')).toEqual([
      'pos_jobs_retried_total{task="runs.timer"} 1',
    ]);
    expect(await linesOf(metrics, 'pos_jobs_dead_lettered_total{')).toEqual([
      'pos_jobs_dead_lettered_total{task="runs.timer"} 1',
    ]);
    expect(await linesOf(metrics, 'pos_job_pickup_delay_seconds_sum{')).toEqual([
      'pos_job_pickup_delay_seconds_sum{task="runs.timer"} 1.5',
    ]);
    expect(await linesOf(metrics, 'pos_job_duration_seconds_count{')).toEqual([
      'pos_job_duration_seconds_count{task="runs.timer"} 4',
    ]);

    expect(lines.map((line) => [line.level, line.event])).toEqual([
      ['debug', 'job.started'],
      ['info', 'job.succeeded'],
      ['info', 'job.retry_scheduled'],
      ['warn', 'job.dead_lettered'],
      ['warn', 'job.retry_scheduled'],
    ]);
    expect(lines[3]?.fields).toEqual({
      task: 'runs.timer',
      jobId: '42',
      jobKey: 'timer:tmr_1',
      queue: null,
      tenantId: attempt.tenantId,
      correlationId: attempt.correlationId,
      attempt: 2,
      maxAttempts: 10,
      result: 'DEAD_LETTERED',
      durationMs: 100,
      code: 'PERMANENT:VALIDATION_FAILED',
      reason: 'PERMANENT',
    });
  });

  it('forwards invariants and logs the first line of runner messages', () => {
    const { lines, invariants, telemetry } = setup();
    telemetry.onInvariant?.('jobs.invalid_envelope');
    telemetry.onRunnerLog('error', "Failed task 7 with error 'job retry hand-off failed':\n  at x");
    telemetry.onRunnerLog('warning', 'pool reconnecting');
    expect(invariants).toEqual(['jobs.invalid_envelope']);
    expect(lines).toEqual([
      {
        level: 'error',
        fields: { reason: "Failed task 7 with error 'job retry hand-off failed':" },
        event: 'worker.runner_error',
      },
      { level: 'warn', fields: { reason: 'pool reconnecting' }, event: 'worker.runner_warning' },
    ]);
  });
});

describe('NO_DEAD_LETTERS_YET', () => {
  it('fails the hand-off so Graphile keeps the job', async () => {
    const failedAt = '2026-12-11T10:00:00.000Z' as Instant;
    const item = {
      sourceKind: 'JOB' as const,
      task: attempt.task,
      tenantId: attempt.tenantId,
      jobKey: attempt.jobKey,
      payload: {},
      attempts: 10,
      firstFailedAt: failedAt,
      lastFailedAt: failedAt,
      lastErrorCode: 'TASK_TIMEOUT',
      lastErrorClass: 'TIMEOUT' as const,
      errorFingerprint: 'sha256:00',
      correlationId: attempt.correlationId,
      causationId: null,
    };
    await expect(
      NO_DEAD_LETTERS_YET.deadLetter(Object.freeze({}) as Tx, item),
    ).rejects.toBeInstanceOf(KernelInvariantError);
  });
});
