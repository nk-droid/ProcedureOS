import type { CorrelationId, Instant } from '@procedureos/contracts';
import { Database, KERNEL_CRONS, Secret, TaskRegistry } from '@procedureos/kernel';
import { FixedClock } from '@procedureos/kernel/testing';
import { Registry } from 'prom-client';
import { afterAll, describe, expect, it } from 'vitest';
import { composeMaintenance, maintenanceTelemetry } from './maintenance.js';
import { registryRecorder } from '../metrics.js';

function setup() {
  const metrics = new Registry();
  const lines: { level: string; fields: object; event: string }[] = [];
  const log = (level: string) => (fields: object, event: string) => {
    lines.push({ level, fields, event });
  };
  const logger = { debug: log('debug'), info: log('info'), warn: log('warn'), error: log('error') };
  return {
    metrics,
    lines,
    telemetry: maintenanceTelemetry(
      registryRecorder(metrics, { cron: Object.values(KERNEL_CRONS) }),
      logger,
    ),
  };
}

const linesOf = async (metrics: Registry, prefix: string) =>
  (await metrics.metrics()).split('\n').filter((line) => line.startsWith(prefix));

// Pools connect lazily: composing the tasks never reaches this address.
const db = new Database({
  POS_ROLE: 'worker',
  POS_INSTANCE_ID: 'unit',
  DATABASE_URL_APP: new Secret('postgres://pos_app:x@127.0.0.1:9/none'),
  DATABASE_URL_KERNEL: new Secret('postgres://pos_kernel:x@127.0.0.1:9/none'),
  DB_POOL_APP_MAX: 1,
  DB_POOL_KERNEL_MAX: 1,
  DB_SSL_MODE: 'disable',
});

afterAll(async () => {
  await db.end();
});

describe('composeMaintenance (T02-036)', () => {
  it('registers the kernel cron tasks and their PLATFORM cron items', () => {
    const tasks = new TaskRegistry();
    const crons = composeMaintenance({ tasks, db, clock: new FixedClock(), hooks: {} });
    tasks.seal();
    crons.seal();
    expect(crons.keys()).toEqual(Object.values(KERNEL_CRONS).sort());
    expect(tasks.keys()).toEqual(Object.values(KERNEL_CRONS).sort());
    expect(() => {
      crons.checkTasks(tasks);
    }).not.toThrow();
    expect(crons.get(KERNEL_CRONS.sweep)).toMatchObject({
      schedule: '* * * * *',
      backfillPeriodMs: 0,
    });
    // T02-035: the daily retention purges of inbound events and dead-letter items.
    expect(crons.get(KERNEL_CRONS.inboundPurge)).toMatchObject({
      schedule: '20 3 * * *',
      backfillPeriodMs: 86_400_000,
    });
    expect(crons.get(KERNEL_CRONS.dlqPurge)).toMatchObject({
      schedule: '40 3 * * *',
      backfillPeriodMs: 86_400_000,
    });
  });
});

describe('maintenanceTelemetry (S02 design §8)', () => {
  it('counts recovered jobs and logs worker.recovered_jobs; a quiet sweep logs nothing', async () => {
    const { metrics, lines, telemetry } = setup();
    telemetry.maintenance.onSweep?.({ runnerIds: [], recoveredJobs: 0 });
    expect(lines).toEqual([]);
    telemetry.maintenance.onSweep?.({ runnerIds: ['pos-worker-a-0123456789ab'], recoveredJobs: 3 });
    expect(await linesOf(metrics, 'pos_worker_recovered_jobs_total')).toEqual([
      'pos_worker_recovered_jobs_total 3',
    ]);
    expect(lines).toEqual([
      {
        level: 'warn',
        fields: { count: 3, result: 'RECOVERED' },
        event: 'worker.recovered_jobs',
      },
    ]);
  });

  it('gauges DEFAULT audit partition rows and warns while there are any', async () => {
    const { metrics, lines, telemetry } = setup();
    telemetry.maintenance.onPartitions?.({ created: 1, defaultRows: 0 });
    telemetry.maintenance.onPartitions?.({ created: 0, defaultRows: 7 });
    expect(await linesOf(metrics, 'pos_audit_default_partition_rows')).toEqual([
      'pos_audit_default_partition_rows 7',
    ]);
    expect(lines.map((l) => [l.level, l.fields])).toEqual([
      ['info', { count: 1, result: 'ENSURED' }],
      ['warn', { count: 7, result: 'DEFAULT_PARTITION_USED' }],
    ]);
  });

  it('logs each purge run with its task and outcome', () => {
    const { lines, telemetry } = setup();
    const run = {
      cutoff: '2026-12-11T09:00:00.000Z' as Instant,
      batches: 1,
      durationMs: 12,
    };
    telemetry.maintenance.onPurge?.({
      ...run,
      target: 'idempotency_records',
      deleted: 40,
      complete: true,
      contended: false,
    });
    telemetry.maintenance.onPurge?.({
      ...run,
      target: 'outbox_events',
      deleted: 0,
      complete: false,
      contended: true,
    });
    telemetry.maintenance.onPurge?.({
      ...run,
      target: 'outbox_events',
      deleted: 1_000_000,
      complete: false,
      contended: false,
    });
    for (const target of ['inbound_events', 'dead_letter_items'] as const) {
      telemetry.maintenance.onPurge?.({
        ...run,
        target,
        deleted: 2,
        complete: true,
        contended: false,
      });
    }
    expect(lines.map((l) => [l.event, l.fields])).toEqual([
      [
        'maintenance.purged',
        { task: 'kernel.idempotency.purge', count: 40, durationMs: 12, result: 'COMPLETE' },
      ],
      [
        'maintenance.purged',
        { task: 'kernel.outbox.purge', count: 0, durationMs: 12, result: 'CONTENDED' },
      ],
      [
        'maintenance.purged',
        { task: 'kernel.outbox.purge', count: 1_000_000, durationMs: 12, result: 'PARTIAL' },
      ],
      [
        'maintenance.purged',
        { task: 'kernel.inbound.purge', count: 2, durationMs: 12, result: 'COMPLETE' },
      ],
      [
        'maintenance.purged',
        { task: 'kernel.dlq.purge', count: 2, durationMs: 12, result: 'COMPLETE' },
      ],
    ]);
  });

  it('counts cron executions by key and logs cron.tick, skipped ticks included', async () => {
    const { metrics, lines, telemetry } = setup();
    const tick = {
      key: 'kernel.workers.sweep',
      task: 'kernel.workers.sweep',
      scheduledFor: '2026-12-11T09:00:00.000Z' as Instant,
      backfilled: false,
      jobKey: 'cron:kernel.workers.sweep:2026-12-11T09:00:00.000Z',
      correlationId: 'cor_01JF0000000000000000000002' as CorrelationId,
    };
    telemetry.cron.onTick?.(tick);
    telemetry.cron.onTick?.({ ...tick, backfilled: true });
    telemetry.cron.onSkipped?.({
      key: 'kernel.workers.sweep',
      task: 'kernel.workers.sweep',
      missed: 4,
      since: '2026-12-11T08:55:00.000Z' as Instant,
    });
    expect(await linesOf(metrics, 'pos_cron_executions_total')).toEqual([
      'pos_cron_executions_total{key="kernel.workers.sweep"} 2',
    ]);
    expect(lines).toEqual([
      {
        level: 'info',
        fields: {
          task: tick.task,
          jobKey: tick.jobKey,
          correlationId: tick.correlationId,
          result: 'STARTED',
        },
        event: 'cron.tick',
      },
      {
        level: 'info',
        fields: {
          task: tick.task,
          jobKey: tick.jobKey,
          correlationId: tick.correlationId,
          result: 'BACKFILLED',
        },
        event: 'cron.tick',
      },
      {
        level: 'warn',
        fields: {
          task: 'kernel.workers.sweep',
          jobKey: 'cron:kernel.workers.sweep',
          count: 4,
          result: 'SKIPPED',
        },
        event: 'cron.tick',
      },
    ]);
  });
});
