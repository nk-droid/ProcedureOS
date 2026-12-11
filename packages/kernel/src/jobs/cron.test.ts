import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import { UlidGenerator } from '../ids/ulid-generator.js';
import {
  CronDefinitionError,
  CronRegistry,
  cronTickEnvelope,
  defineCron,
  graphileCronItems,
  missedCronTicks,
} from './cron.js';
import type { CronSpec } from './cron.js';
import { TaskRegistry, defineTask } from './define-task.js';
import { parseJobEnvelope } from './scheduler.js';

const sweep = defineTask({
  key: 'kernel.workers.sweep',
  payload: z.strictObject({}),
  scope: 'PLATFORM',
  maxAttempts: 2,
  timeoutMs: 30_000,
  handler: () => Promise.resolve(),
});
const report = defineTask({
  key: 'ops.report',
  payload: z.strictObject({ format: z.enum(['csv', 'json']) }),
  scope: 'PLATFORM',
  handler: () => Promise.resolve(),
});
const tenantTask = defineTask({
  key: 'runtime.advance',
  payload: z.strictObject({}),
  scope: 'TENANT',
  handler: () => Promise.resolve(),
});
const tasks = new TaskRegistry().register(sweep).register(report).register(tenantTask).seal();

const spec = (overrides: Partial<CronSpec> = {}): CronSpec => ({
  key: 'kernel.workers.sweep',
  schedule: '* * * * *',
  task: 'kernel.workers.sweep',
  ...overrides,
});

const at = (iso: string) => new Date(iso);

describe('defineCron', () => {
  it('applies defaults and freezes the definition (S02-DR-090)', () => {
    const cron = defineCron(spec());
    expect(Object.isFrozen(cron)).toBe(true);
    expect(cron).toMatchObject({
      key: 'kernel.workers.sweep',
      schedule: '* * * * *',
      task: 'kernel.workers.sweep',
      payload: {},
      backfillPeriodMs: 0,
    });
  });

  it('matches whole UTC minutes against the schedule', () => {
    const nightly = defineCron(spec({ key: 'kernel.partitions.ensure', schedule: '0 2 * * *' }));
    expect(nightly.matches(at('2026-12-11T02:00:00.000Z'))).toBe(true);
    expect(nightly.matches(at('2026-12-11T02:01:00.000Z'))).toBe(false);
    expect(nightly.matches(at('2026-12-11T03:00:00.000Z'))).toBe(false);
  });

  it.each([
    ['key', { key: 'Sweep' }],
    ['key', { key: 'kernel' }],
    ['task', { task: 'nope' }],
    ['schedule', { schedule: '* * * *' }],
    ['schedule', { schedule: '61 * * * *' }],
    ['schedule', { schedule: '@hourly' }],
    ['backfillPeriodMs', { backfillPeriodMs: -1 }],
    ['backfillPeriodMs', { backfillPeriodMs: 8 * 24 * 60 * 60 * 1000 }],
    ['backfillPeriodMs', { backfillPeriodMs: 1.5 }],
  ] as const)('rejects an invalid %s', (_field, overrides) => {
    expect(() => defineCron(spec(overrides))).toThrow(CronDefinitionError);
  });
});

describe('CronRegistry', () => {
  it('lists crons in key order and refuses duplicates and late registration', () => {
    const registry = new CronRegistry()
      .register(defineCron(spec({ key: 'kernel.z' })))
      .register(defineCron(spec({ key: 'kernel.a' })));
    expect(registry.keys()).toEqual(['kernel.a', 'kernel.z']);
    expect(() => registry.register(defineCron(spec({ key: 'kernel.a' })))).toThrow(
      /already registered/,
    );
    registry.seal();
    expect(registry.sealed).toBe(true);
    expect(() => registry.register(defineCron(spec({ key: 'kernel.b' })))).toThrow(/sealed/);
  });

  it('refuses hand-made definitions', () => {
    const fake = { ...defineCron(spec()) };
    expect(() => new CronRegistry().register(fake)).toThrow(/defineCron/);
  });

  it('accepts registered PLATFORM tasks whose schema takes the payload', () => {
    const registry = new CronRegistry()
      .register(defineCron(spec()))
      .register(
        defineCron(spec({ key: 'ops.daily', task: 'ops.report', payload: { format: 'csv' } })),
      )
      .seal();
    expect(() => {
      registry.checkTasks(tasks);
    }).not.toThrow();
  });

  it.each([
    ['an unknown task', { task: 'ops.unknown' }, /not a registered task/],
    ['a TENANT task', { task: 'runtime.advance' }, /PLATFORM/],
    ['a payload the task refuses', { task: 'ops.report', payload: { format: 'pdf' } }, /payload/],
  ] as const)('refuses %s', (_case, overrides, message) => {
    const registry = new CronRegistry().register(defineCron(spec(overrides))).seal();
    expect(() => {
      registry.checkTasks(tasks);
    }).toThrow(message);
  });
});

describe('graphileCronItems', () => {
  it('builds one identified crontab item per cron with its payload and physical attempts', () => {
    const registry = new CronRegistry()
      .register(defineCron(spec({ backfillPeriodMs: 3_600_000 })))
      .seal();
    const [item] = graphileCronItems(registry);
    expect(item).toMatchObject({
      task: 'kernel.workers.sweep',
      identifier: 'kernel.workers.sweep',
      options: { backfillPeriod: 3_600_000, maxAttempts: 3 },
      payload: { __posCron: 'kernel.workers.sweep', data: {} },
    });
  });
});

describe('cronTickEnvelope', () => {
  const ids = new UlidGenerator();
  const tickPayload = {
    __posCron: 'kernel.workers.sweep',
    data: {},
    _cron: { ts: '2026-12-11T10:05:00.000Z', backfilled: false },
  };

  it('turns a tick into a logical platform job keyed by cron and minute', () => {
    const converted = cronTickEnvelope(tickPayload, sweep, ids);
    expect(converted).not.toBeNull();
    const envelope = parseJobEnvelope(converted?.envelope);
    expect(envelope?.data).toEqual({});
    expect(envelope?.__pos).toMatchObject({
      tenantId: null,
      baseKey: 'cron:kernel.workers.sweep:2026-12-11T10:05:00.000Z',
      attempt: 1,
      maxAttempts: 2,
      timeoutMs: 30_000,
      queue: null,
      priority: null,
      causationId: null,
    });
    expect(converted?.tick).toMatchObject({
      key: 'kernel.workers.sweep',
      task: 'kernel.workers.sweep',
      scheduledFor: '2026-12-11T10:05:00.000Z',
      backfilled: false,
      jobKey: 'cron:kernel.workers.sweep:2026-12-11T10:05:00.000Z',
    });
    expect(converted?.tick.correlationId).toMatch(/^cor_/);
  });

  it('marks backfilled ticks', () => {
    const converted = cronTickEnvelope(
      { ...tickPayload, _cron: { ts: tickPayload._cron.ts, backfilled: true } },
      sweep,
      ids,
    );
    expect(converted?.tick.backfilled).toBe(true);
  });

  it.each([
    ['a kernel envelope', { data: {}, __pos: {}, __posCron: 'kernel.workers.sweep', _cron: {} }],
    ['a payload without a tick', { __posCron: 'kernel.workers.sweep', data: {} }],
    ['a foreign cron payload', { _cron: { ts: '2026-12-11T10:05:00.000Z' } }],
    ['a malformed tick time', { ...tickPayload, _cron: { ts: 'yesterday' } }],
    ['no object', 'tick'],
  ])('leaves %s alone', (_case, payload) => {
    expect(cronTickEnvelope(payload, sweep, ids)).toBeNull();
  });
});

describe('missedCronTicks', () => {
  const everyMinute = defineCron(spec());

  it('counts ticks due between the last one and the start, minus a grace period', () => {
    // Last tick 10:00; the worker starts at 10:05:30: 10:01 … 10:05 were missed.
    expect(
      missedCronTicks(everyMinute, at('2026-12-11T10:00:00.000Z'), at('2026-12-11T10:05:30.000Z')),
    ).toBe(5);
    // 10:05 is within the grace period: another instance may be adding it.
    expect(
      missedCronTicks(everyMinute, at('2026-12-11T10:00:00.000Z'), at('2026-12-11T10:05:03.000Z')),
    ).toBe(4);
  });

  it('counts nothing when the last tick is the latest due', () => {
    expect(
      missedCronTicks(everyMinute, at('2026-12-11T10:05:00.000Z'), at('2026-12-11T10:05:40.000Z')),
    ).toBe(0);
  });

  it('leaves out ticks Graphile backfills', () => {
    const backfilled = defineCron(spec({ backfillPeriodMs: 3 * 60_000 }));
    // 10:03 … 10:05 are within three minutes of the start and are backfilled.
    expect(
      missedCronTicks(backfilled, at('2026-12-11T10:00:00.000Z'), at('2026-12-11T10:05:30.000Z')),
    ).toBe(2);
  });

  it('only counts matching minutes', () => {
    const nightly = defineCron(spec({ schedule: '0 2 * * *' }));
    expect(
      missedCronTicks(nightly, at('2026-12-09T02:00:00.000Z'), at('2026-12-11T12:00:00.000Z')),
    ).toBe(2);
  });

  it('looks back at most 31 days', () => {
    expect(
      missedCronTicks(everyMinute, at('2025-01-01T00:00:00.000Z'), at('2026-12-11T00:00:00.000Z')),
    ).toBeLessThanOrEqual(31 * 24 * 60);
  });
});
