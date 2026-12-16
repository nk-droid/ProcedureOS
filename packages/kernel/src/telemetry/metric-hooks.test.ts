import type { CorrelationId, PrefixedId, TenantId } from '@procedureos/contracts';
import { describe, expect, it } from 'vitest';
import type { JobAttempt } from '../jobs/task-wrapper.js';
import {
  recordCommand,
  recordDelivery,
  recordJobFinished,
  recordJobStarted,
  recordOutboxBacklog,
  recordPublishedBatch,
  recordQuery,
} from './metric-hooks.js';
import {
  KERNEL_METRICS,
  LABEL_REGISTRIES,
  MemoryMetricBackend,
  MetricRegistry,
} from './metrics.js';
import type { LabelRegistry } from './metrics.js';

const correlationId = 'cor_01JFAKE0000000000000000000' as CorrelationId;
const tenantId = 'tnt_01JFAKE0000000000000000000' as TenantId;

function harness() {
  const backend = new MemoryMetricBackend();
  const labelValues: Partial<Record<LabelRegistry, readonly string[]>> = {
    ...Object.fromEntries(LABEL_REGISTRIES.map((name) => [name, []])),
    command: ['approveStep'],
    query: ['listRoles'],
    task: ['pos.event.deliver'],
    consumer: ['analytics.onStepApproved'],
    event_type: ['StepApproved'],
  };
  const metrics = new MetricRegistry({ backend, labelValues }).define(KERNEL_METRICS);
  const series = (name: string) => backend.series(name);
  return { metrics, series };
}

describe('recordCommand', () => {
  it('counts the outcome, its duration and the time spent per stage', () => {
    const { metrics, series } = harness();
    recordCommand(metrics, {
      command: 'approveStep',
      result: 'REJECTED',
      correlationId,
      tenantId,
      auditRows: 1,
      durationMs: 40,
      code: 'IDEMPOTENCY_KEY_REUSED',
      stage: 'S10',
      stages: { S3: 2, S10: 8 },
    });
    expect(series('pos_command_total')).toEqual([
      {
        labels: {
          command: 'approveStep',
          result: 'REJECTED',
          code: 'IDEMPOTENCY_KEY_REUSED',
          stage: 'S10',
        },
        value: 1,
        count: 0,
      },
    ]);
    expect(series('pos_command_duration_seconds')[0]).toMatchObject({ value: 0.04, count: 1 });
    expect(series('pos_idempotency_key_reused_total')[0]?.labels).toEqual({
      command: 'approveStep',
    });
    expect(
      series('pos_command_stage_duration_seconds').map((s) => [s.labels['stage'], s.value]),
    ).toEqual([
      ['S3', 0.002],
      ['S10', 0.008],
    ]);
  });

  it('counts replays and an unregistered command as other', () => {
    const { metrics, series } = harness();
    recordCommand(metrics, {
      command: 'approveStep',
      result: 'REPLAYED',
      correlationId,
      tenantId,
      auditRows: 0,
      durationMs: 1,
    });
    recordCommand(metrics, {
      command: 'dropTables',
      result: 'REJECTED',
      correlationId,
      tenantId,
      auditRows: 1,
      durationMs: 1,
    });
    expect(series('pos_idempotency_replays_total')[0]?.labels).toEqual({ command: 'approveStep' });
    expect(series('pos_command_total').map((s) => s.labels['command'])).toEqual([
      'approveStep',
      'other',
    ]);
  });
});

describe('recordQuery', () => {
  it('counts the outcome by code and its duration', () => {
    const { metrics, series } = harness();
    recordQuery(metrics, {
      query: 'listRoles',
      result: 'REJECTED',
      correlationId,
      tenantId,
      auditRows: 1,
      durationMs: 5,
      code: 'FORBIDDEN',
    });
    expect(series('pos_query_total')[0]?.labels).toEqual({
      query: 'listRoles',
      result: 'REJECTED',
      code: 'FORBIDDEN',
    });
    expect(series('pos_query_duration_seconds')[0]).toMatchObject({ value: 0.005, count: 1 });
  });
});

describe('job attempts', () => {
  const attempt: JobAttempt = {
    task: 'pos.event.deliver',
    jobId: '1',
    jobKey: 'k',
    queue: null,
    tenantId,
    correlationId,
    attempt: 1,
    maxAttempts: 3,
    pickupDelayMs: 250,
  };

  it('records the pickup delay, outcome, retries and dead letters', () => {
    const { metrics, series } = harness();
    recordJobStarted(metrics, attempt);
    recordJobFinished(metrics, { ...attempt, outcome: 'RETRY_SCHEDULED', durationMs: 100 });
    recordJobFinished(metrics, { ...attempt, outcome: 'DEAD_LETTERED', durationMs: 100 });
    expect(series('pos_job_pickup_delay_seconds')[0]).toMatchObject({ value: 0.25, count: 1 });
    expect(series('pos_jobs_total').map((s) => s.labels['result'])).toEqual([
      'RETRY_SCHEDULED',
      'DEAD_LETTERED',
    ]);
    expect(series('pos_job_duration_seconds')[0]).toMatchObject({ value: 0.2, count: 2 });
    expect(series('pos_jobs_retried_total')[0]?.value).toBe(1);
    expect(series('pos_jobs_dead_lettered_total')[0]?.value).toBe(1);
  });
});

describe('deliveries and publish batches', () => {
  it('records delivery results, duplicates and stale deliveries', () => {
    const { metrics, series } = harness();
    const base = {
      consumerKey: 'analytics.onStepApproved',
      eventId: 'obx_01JFAKE0000000000000000000' as PrefixedId<'obx'>,
      eventType: 'StepApproved',
      tenantId,
      correlationId,
      attempt: 1,
      durationMs: 10,
    };
    recordDelivery(metrics, { ...base, result: 'DUPLICATE' });
    recordDelivery(metrics, { ...base, result: 'STALE' });
    expect(series('pos_event_deliveries_total').map((s) => s.labels['result'])).toEqual([
      'DUPLICATE',
      'STALE',
    ]);
    expect(series('pos_event_duplicates_total')[0]?.value).toBe(1);
    expect(series('pos_event_stale_ignored_total')[0]?.value).toBe(1);
  });

  it('records published events, their lag and failed fan-outs by event type', () => {
    const { metrics, series } = harness();
    recordPublishedBatch(metrics, {
      selected: 2,
      published: [
        {
          eventId: 'obx_01JFAKE0000000000000000001',
          eventType: 'StepApproved',
          tenantId,
          jobs: 1,
          lagMs: 1500,
        },
      ],
      failures: [
        {
          eventId: 'obx_01JFAKE0000000000000000002',
          eventType: 'StepApproved',
          tenantId,
          correlationId,
          attempts: 1,
          errorCode: 'DEPENDENCY_UNAVAILABLE',
          outcome: 'RETRY_SCHEDULED',
        },
      ],
      isolated: true,
      durationMs: 3,
    });
    expect(series('pos_outbox_published_total')[0]).toMatchObject({
      labels: { event_type: 'StepApproved' },
      value: 1,
    });
    expect(series('pos_outbox_publish_lag_seconds')[0]).toMatchObject({ value: 1.5, count: 1 });
    expect(series('pos_outbox_fanout_failures_total')[0]?.value).toBe(1);
  });

  it('sets the backlog gauges from the latest read', () => {
    const { metrics, series } = harness();
    recordOutboxBacklog(metrics, { pending: 7, oldestAgeSeconds: 42.5 });
    recordOutboxBacklog(metrics, { pending: 0, oldestAgeSeconds: 0 });
    expect(series('pos_outbox_pending')).toMatchObject([{ labels: {}, value: 0 }]);
    expect(series('pos_outbox_oldest_pending_age_seconds')).toMatchObject([{ value: 0 }]);
    recordOutboxBacklog(metrics, { pending: 3, oldestAgeSeconds: 1.25 });
    expect(series('pos_outbox_pending')[0]?.value).toBe(3);
    expect(series('pos_outbox_oldest_pending_age_seconds')[0]?.value).toBe(1.25);
  });
});
