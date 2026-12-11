import type { TenantId } from '@procedureos/contracts';
import type {
  JobAttempt,
  PublishedBatch,
  PublishedEvent,
  ShutdownEvent,
} from '@procedureos/kernel';
import { FixedClock } from '@procedureos/kernel/testing';
import { describe, expect, it } from 'vitest';
import {
  apiShutdownTelemetry,
  drain,
  meteredJobHooks,
  meteredOutboxHooks,
  shutdownLog,
  shutdownReadinessCheck,
  stopAll,
  usageMeter,
  workerShutdownTelemetry,
} from './lifecycle.js';

const TENANT = 'tnt_01JF0000000000000000000009' as TenantId;
const OTHER = 'tnt_01JF0000000000000000000010' as TenantId;

function recorder() {
  const lines: { level: string; fields: object; event: string }[] = [];
  const log = (level: string) => (fields: object, event: string) => {
    lines.push({ level, fields, event });
  };
  return {
    lines,
    logger: { debug: log('debug'), info: log('info'), warn: log('warn'), error: log('error') },
  };
}

describe('shutdown logs (S02 design §8.1)', () => {
  it('maps every sequence event to a level and allow-listed fields', () => {
    const events: ShutdownEvent[] = [
      { type: 'started', signal: 'SIGTERM' },
      { type: 'step_failed', step: 'jobs', errorName: 'AggregateError' },
      { type: 'completed', signal: 'SIGTERM', durationMs: 812, exitCode: 0 },
      { type: 'completed', signal: 'SIGTERM', durationMs: 812, exitCode: 1 },
      { type: 'forced', signal: 'SIGINT' },
      { type: 'deadline_exceeded', signal: 'SIGTERM', step: 'database', durationMs: 30_000 },
    ];
    expect(events.map(shutdownLog)).toEqual([
      { level: 'info', fields: { signal: 'SIGTERM', result: 'STARTED' } },
      { level: 'error', fields: { stage: 'jobs', reason: 'AggregateError', result: 'FAILED' } },
      {
        level: 'info',
        fields: { signal: 'SIGTERM', durationMs: 812, code: '0', result: 'COMPLETED' },
      },
      {
        level: 'error',
        fields: { signal: 'SIGTERM', durationMs: 812, code: '1', result: 'COMPLETED' },
      },
      { level: 'warn', fields: { signal: 'SIGINT', result: 'FORCED' } },
      {
        level: 'error',
        fields: {
          signal: 'SIGTERM',
          stage: 'database',
          durationMs: 30_000,
          result: 'DEADLINE_EXCEEDED',
        },
      },
    ]);
  });

  it('logs worker.shutdown for the worker and process.shutdown for the api', () => {
    const { lines, logger } = recorder();
    workerShutdownTelemetry(logger)({ type: 'started', signal: 'SIGTERM' });
    apiShutdownTelemetry(logger)({ type: 'forced', signal: 'SIGINT' });
    expect(lines.map((l) => [l.level, l.event])).toEqual([
      ['info', 'worker.shutdown'],
      ['warn', 'process.shutdown'],
    ]);
  });
});

describe('shutdown steps', () => {
  it('fails readiness once the process stops accepting', async () => {
    const lifecycle = { accepting: true };
    const check = shutdownReadinessCheck(lifecycle);
    expect(check.name).toBe('accepting');
    expect(await check.check()).toBe(true);
    lifecycle.accepting = false;
    expect(await check.check()).toBe(false);
  });

  it('waits for every stop, then fails if any failed', async () => {
    const finished: string[] = [];
    const slow = () =>
      new Promise<void>((resolve) => {
        setTimeout(() => {
          finished.push('runner');
          resolve();
        }, 30);
      });
    const failing = () => Promise.reject(new Error('publisher stuck'));
    await expect(stopAll([slow, failing])).rejects.toBeInstanceOf(AggregateError);
    expect(finished).toEqual(['runner']);
    await expect(stopAll([() => Promise.resolve(), slow])).resolves.toBeUndefined();
  });

  it('drains a server and closes its connections once the drain time has passed', async () => {
    let closeAll = 0;
    let release: () => void = () => undefined;
    const app = {
      close: () =>
        new Promise<undefined>((resolve) => {
          release = () => {
            resolve(undefined);
          };
        }),
      server: {
        closeAllConnections: () => {
          closeAll += 1;
          release();
        },
      },
    };
    const started = performance.now();
    await drain(app, 50);
    expect(closeAll).toBe(1);
    expect(performance.now() - started).toBeGreaterThanOrEqual(45);

    const quick = { close: () => Promise.resolve(undefined), server: app.server };
    await drain(quick, 50);
    await new Promise((resolve) => setTimeout(resolve, 80));
    expect(closeAll).toBe(1);
  });
});

describe('usage (S02-DR-126)', () => {
  const attempt = (tenantId: TenantId | null): JobAttempt => ({
    task: 'runs.timer',
    jobId: '42',
    jobKey: 'timer:tmr_1',
    queue: null,
    tenantId,
    correlationId: 'cor_01JF0000000000000000000002',
    attempt: 1,
    maxAttempts: 10,
    pickupDelayMs: 5,
  });

  it('counts tenant job attempts and published events, flushed as tenant.usage logs', () => {
    const { lines, logger } = recorder();
    const clock = new FixedClock('2026-12-11T09:00:00.000Z');
    const usage = usageMeter(clock, logger);
    const started: JobAttempt[] = [];
    const jobs = meteredJobHooks({ onAttemptStarted: (a: JobAttempt) => started.push(a) }, usage);
    jobs.onAttemptStarted(attempt(TENANT));
    jobs.onAttemptStarted(attempt(TENANT));
    jobs.onAttemptStarted(attempt(null));
    expect(started).toHaveLength(3);

    const batches: PublishedBatch[] = [];
    const outbox = meteredOutboxHooks({ onBatch: (b) => batches.push(b) }, usage);
    const event: PublishedEvent = {
      eventId: 'obx_01JF0000000000000000000003',
      eventType: 'ProcedureCreated',
      tenantId: OTHER,
      jobs: 1,
      lagMs: 4,
    };
    const batch: PublishedBatch = {
      selected: 2,
      published: [event, event],
      failures: [],
      durationMs: 3,
      isolated: false,
    };
    outbox.onBatch?.(batch);
    expect(batches).toEqual([batch]);

    clock.advance(60_000);
    usage.flush();
    expect(lines.map((l) => [l.level, l.event, l.fields])).toEqual([
      [
        'info',
        'tenant.usage',
        expect.objectContaining({ tenantId: TENANT, jobs: 2, outboxEvents: 0 }) as object,
      ],
      [
        'info',
        'tenant.usage',
        expect.objectContaining({ tenantId: OTHER, jobs: 0, outboxEvents: 2 }) as object,
      ],
    ]);
    expect(lines[0]?.fields).toMatchObject({
      from: '2026-12-11T09:00:00.000Z',
      to: '2026-12-11T09:01:00.000Z',
    });
  });
});
