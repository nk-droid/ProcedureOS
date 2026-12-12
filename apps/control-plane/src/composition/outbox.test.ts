import type { CorrelationId, PrefixedId, TenantId } from '@procedureos/contracts';
import type { FanoutFailure, OutboxBacklog, PublishedBatch } from '@procedureos/kernel';
import { Registry } from 'prom-client';
import { describe, expect, it, vi } from 'vitest';
import { OutboxBacklogProbe, outboxTelemetry, publisherHeartbeatGauge } from './outbox.js';
import { registryRecorder } from '../kernel/metrics.js';

const tenantId = 'tnt_01JF0000000000000000000009' as TenantId;
const correlationId = 'cor_01JF0000000000000000000002' as CorrelationId;
const eventId = (n: number) =>
  `obx_01JF00000000000000000000${String(n).padStart(2, '0')}` as PrefixedId<'obx'>;

const failure = (overrides: Partial<FanoutFailure>): FanoutFailure => ({
  eventId: eventId(9),
  eventType: 'ExecutionStarted',
  tenantId,
  correlationId,
  attempts: 3,
  outcome: 'RETRY_SCHEDULED',
  errorCode: 'DEPENDENCY_UNAVAILABLE',
  retryDelayMs: 4_000,
  ...overrides,
});

const batch: PublishedBatch = {
  selected: 4,
  published: [
    { eventId: eventId(1), eventType: 'ExecutionStarted', tenantId, jobs: 2, lagMs: 250 },
    { eventId: eventId(2), eventType: 'ExecutionStarted', tenantId, jobs: 2, lagMs: 1_250 },
  ],
  failures: [
    failure({ invariant: 'jobs.invalid_queue', errorCode: 'INTERNAL_ERROR' }),
    failure({ eventType: 'TaskAssigned', attempts: 10, outcome: 'DEAD_LETTERED' }),
  ],
  isolated: true,
  durationMs: 40,
};

function setup() {
  const metrics = new Registry();
  const lines: { level: string; fields: object; event: string }[] = [];
  const invariants: string[] = [];
  const log = (level: string) => (fields: object, event: string) => {
    lines.push({ level, fields, event });
  };
  const logger = { debug: log('debug'), info: log('info'), warn: log('warn'), error: log('error') };
  const hooks = outboxTelemetry(
    registryRecorder(metrics, { event_type: ['ExecutionStarted', 'TaskAssigned'] }),
    logger,
    (invariant) => invariants.push(invariant),
  );
  return { metrics, lines, invariants, hooks };
}

const linesOf = async (metrics: Registry, prefix: string) =>
  (await metrics.metrics()).split('\n').filter((line) => line.startsWith(prefix));

describe('outboxTelemetry (S02 design §8)', () => {
  it('counts publications and failures by event type and times publication lag', async () => {
    const { metrics, hooks } = setup();
    hooks.onBatch?.(batch);
    expect(await linesOf(metrics, 'pos_outbox_published_total{')).toEqual([
      'pos_outbox_published_total{event_type="ExecutionStarted"} 2',
    ]);
    expect(await linesOf(metrics, 'pos_outbox_fanout_failures_total{')).toEqual([
      'pos_outbox_fanout_failures_total{event_type="ExecutionStarted"} 1',
      'pos_outbox_fanout_failures_total{event_type="TaskAssigned"} 1',
    ]);
    expect(await linesOf(metrics, 'pos_outbox_publish_lag_seconds_sum')).toEqual([
      'pos_outbox_publish_lag_seconds_sum 1.5',
    ]);
  });

  it('logs failures with allow-listed fields and forwards invariants', () => {
    const { lines, invariants, hooks } = setup();
    hooks.onBatch?.(batch);
    hooks.onBatch?.({
      ...batch,
      published: [],
      failures: [
        failure({
          attempts: 10,
          outcome: 'DEAD_LETTER_FAILED',
          handoffErrorCode: 'INTERNAL_ERROR',
        }),
      ],
      isolated: false,
    });
    expect(invariants).toEqual(['jobs.invalid_queue']);
    expect(lines.map((line) => [line.level, line.event])).toEqual([
      ['warn', 'outbox.fanout_failed'],
      ['error', 'outbox.fanout_failed'],
      ['debug', 'outbox.batch_published'],
      ['error', 'outbox.fanout_failed'],
      ['debug', 'outbox.batch_published'],
    ]);
    expect(lines[0]?.fields).toEqual({
      eventId: eventId(9),
      eventType: 'ExecutionStarted',
      tenantId,
      correlationId,
      attempt: 3,
      maxAttempts: 10,
      code: 'INTERNAL_ERROR',
      result: 'RETRY_SCHEDULED',
    });
    expect(lines[2]?.fields).toEqual({ count: 2, durationMs: 40, result: 'ISOLATED' });
    expect(lines[3]?.fields).toMatchObject({
      result: 'DEAD_LETTER_FAILED',
      reason: 'INTERNAL_ERROR',
    });
  });

  it('logs failed batches and the LISTEN session', () => {
    const { lines, invariants, hooks } = setup();
    hooks.onBatchFailed?.({ errorName: 'KernelError', code: 'DEPENDENCY_UNAVAILABLE' });
    hooks.onBatchFailed?.({
      errorName: 'KernelInvariantError',
      code: 'INTERNAL_ERROR',
      invariant: 'db.ended',
    });
    hooks.onListener?.({ type: 'listening', reconnected: false });
    hooks.onListener?.({ type: 'lost', errorName: 'Error' });
    hooks.onListener?.({
      type: 'connect_failed',
      attempt: 2,
      retryInMs: 400,
      errorName: 'KernelError',
    });
    hooks.onListener?.({ type: 'listening', reconnected: true });
    expect(invariants).toEqual(['db.ended']);
    expect(lines).toEqual([
      {
        level: 'warn',
        fields: { code: 'DEPENDENCY_UNAVAILABLE', reason: 'KernelError' },
        event: 'outbox.batch_failed',
      },
      {
        level: 'warn',
        fields: { code: 'INTERNAL_ERROR', reason: 'KernelInvariantError' },
        event: 'outbox.batch_failed',
      },
      { level: 'info', fields: { result: 'CONNECTED' }, event: 'outbox.listener' },
      { level: 'warn', fields: { result: 'LOST', reason: 'Error' }, event: 'outbox.listener' },
      {
        level: 'warn',
        fields: { result: 'CONNECT_FAILED', attempt: 2, reason: 'KernelError' },
        event: 'outbox.listener',
      },
      { level: 'info', fields: { result: 'RECONNECTED' }, event: 'outbox.listener' },
    ]);
  });
});

describe('publisherHeartbeatGauge', () => {
  it('reports the heartbeat age at scrape time, +Inf before the first batch', async () => {
    const metrics = new Registry();
    let age: number | null = null;
    publisherHeartbeatGauge(registryRecorder(metrics), { heartbeatAgeMs: () => age });
    expect(await linesOf(metrics, 'pos_publisher_heartbeat_age_seconds ')).toEqual([
      'pos_publisher_heartbeat_age_seconds +Inf',
    ]);
    age = 1_500;
    expect(await linesOf(metrics, 'pos_publisher_heartbeat_age_seconds ')).toEqual([
      'pos_publisher_heartbeat_age_seconds 1.5',
    ]);
  });
});

describe('OutboxBacklogProbe', () => {
  it('sets the backlog gauges, joins an overlapping read and keeps the last values on failure', async () => {
    const metrics = new Registry();
    const warnings: { fields: object; event: string }[] = [];
    const reads: ((backlog: OutboxBacklog) => void)[] = [];
    let fail = false;
    const probe = new OutboxBacklogProbe({
      metrics: registryRecorder(metrics),
      read: () =>
        fail
          ? Promise.reject(new TypeError('connection terminated'))
          : new Promise<OutboxBacklog>((resolve) => reads.push(resolve)),
      logger: { warn: (fields, event) => warnings.push({ fields, event }) },
    });
    const first = probe.probe();
    const joined = probe.probe();
    expect(joined).toBe(first);
    expect(reads).toHaveLength(1);
    reads[0]?.({ pending: 12, oldestAgeSeconds: 3.5 });
    await first;
    const gauges = async () => [
      ...(await linesOf(metrics, 'pos_outbox_pending ')),
      ...(await linesOf(metrics, 'pos_outbox_oldest_pending_age_seconds ')),
    ];
    expect(await gauges()).toEqual([
      'pos_outbox_pending 12',
      'pos_outbox_oldest_pending_age_seconds 3.5',
    ]);

    fail = true;
    await probe.probe();
    expect(await gauges()).toEqual([
      'pos_outbox_pending 12',
      'pos_outbox_oldest_pending_age_seconds 3.5',
    ]);
    expect(warnings).toEqual([
      { fields: { reason: 'TypeError' }, event: 'outbox.backlog_unavailable' },
    ]);
  });

  it('reads at start, on its interval, and not after stop', async () => {
    vi.useFakeTimers();
    try {
      let reads = 0;
      const probe = new OutboxBacklogProbe({
        metrics: registryRecorder(new Registry()),
        read: () => {
          reads += 1;
          return Promise.resolve({ pending: 0, oldestAgeSeconds: 0 });
        },
        logger: { warn: () => undefined },
        intervalMs: 1_000,
      });
      probe.start();
      probe.start();
      expect(reads).toBe(1);
      await vi.advanceTimersByTimeAsync(2_000);
      expect(reads).toBe(3);
      await probe.stop();
      await vi.advanceTimersByTimeAsync(5_000);
      expect(reads).toBe(3);
    } finally {
      vi.useRealTimers();
    }
  });
});
