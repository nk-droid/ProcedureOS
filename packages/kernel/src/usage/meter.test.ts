import type { TenantId } from '@procedureos/contracts';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { FixedClock } from '../testing/clock.js';
import { UsageMeter } from './meter.js';
import type { TenantUsage } from './meter.js';

const tenantA = 'tnt_01JF0000000000000000000000' as TenantId;
const tenantB = 'tnt_01JF0000000000000000000001' as TenantId;

afterEach(() => {
  vi.useRealTimers();
});

describe('UsageMeter (S02-DR-126)', () => {
  it('reports each tenant with usage once per window and starts a new window', () => {
    const clock = new FixedClock('2026-12-11T10:00:00.000Z');
    const flushed: (readonly TenantUsage[])[] = [];
    const meter = new UsageMeter({ clock, onFlush: (usage) => flushed.push(usage) });
    meter.record(tenantA, 'jobs');
    meter.record(tenantA, 'jobs', 2);
    meter.record(tenantA, 'bytesIn', 512);
    meter.record(tenantB, 'outboxEvents');
    clock.advance(60_000);

    expect(meter.flush()).toEqual([
      {
        tenantId: tenantA,
        from: '2026-12-11T10:00:00.000Z',
        to: '2026-12-11T10:01:00.000Z',
        commands: 0,
        queries: 0,
        jobs: 3,
        auditRows: 0,
        outboxEvents: 0,
        bytesIn: 512,
      },
      expect.objectContaining({ tenantId: tenantB, outboxEvents: 1, jobs: 0 }),
    ]);
    expect(flushed).toHaveLength(1);

    clock.advance(60_000);
    expect(meter.flush()).toEqual([]);
    // Nothing to report: no log line.
    expect(flushed).toHaveLength(1);
    meter.record(tenantB, 'queries');
    expect(meter.flush()[0]).toMatchObject({ from: '2026-12-11T10:02:00.000Z', queries: 1 });
  });

  it('ignores negative and fractional amounts', () => {
    const meter = new UsageMeter({ clock: new FixedClock(), onFlush: () => undefined });
    meter.record(tenantA, 'jobs', -1);
    meter.record(tenantA, 'jobs', 0.5);
    expect(meter.flush()).toEqual([]);
  });

  it('flushes on its timer and once more on stop', () => {
    vi.useFakeTimers();
    const flushed: (readonly TenantUsage[])[] = [];
    const meter = new UsageMeter({
      clock: new FixedClock(),
      onFlush: (usage) => flushed.push(usage),
      flushIntervalMs: 60_000,
    });
    meter.start();
    meter.record(tenantA, 'commands');
    vi.advanceTimersByTime(60_000);
    expect(flushed).toHaveLength(1);
    meter.record(tenantA, 'commands');
    meter.stop();
    expect(flushed).toHaveLength(2);
    vi.advanceTimersByTime(120_000);
    expect(flushed).toHaveLength(2);
  });

  it('keeps counting when the report throws', () => {
    const meter = new UsageMeter({
      clock: new FixedClock(),
      onFlush: () => {
        throw new Error('sink down');
      },
    });
    meter.record(tenantA, 'jobs');
    expect(() => meter.flush()).not.toThrow();
    meter.record(tenantA, 'jobs');
    expect(meter.flush()[0]?.jobs).toBe(1);
  });
});
