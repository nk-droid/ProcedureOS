import type { DeliveryOutcome } from '@procedureos/kernel';
import { Registry } from 'prom-client';
import { describe, expect, it } from 'vitest';
import { deliveryTelemetry } from './delivery.js';
import { registryRecorder } from '../kernel/metrics.js';

const outcome = (overrides: Partial<DeliveryOutcome>): DeliveryOutcome => ({
  consumerKey: 'run-board',
  eventId: 'obx_01JF0000000000000000000001',
  eventType: 'ExecutionStarted',
  tenantId: 'tnt_01JF0000000000000000000009',
  correlationId: 'cor_01JF0000000000000000000002',
  attempt: 1,
  result: 'PROCESSED',
  durationMs: 250,
  ...overrides,
});

function setup() {
  const metrics = new Registry();
  const lines: { level: string; fields: object; event: string }[] = [];
  const invariants: string[] = [];
  const log = (level: string) => (fields: object, event: string) => {
    lines.push({ level, fields, event });
  };
  const logger = { debug: log('debug'), info: log('info'), warn: log('warn'), error: log('error') };
  const hooks = deliveryTelemetry(
    registryRecorder(metrics, { consumer: ['run-board', 'run-timeline'] }),
    logger,
    (invariant) => invariants.push(invariant),
  );
  return { metrics, lines, invariants, hooks };
}

const linesOf = async (metrics: Registry, prefix: string) =>
  (await metrics.metrics()).split('\n').filter((line) => line.startsWith(prefix));

describe('deliveryTelemetry (S02 design §8)', () => {
  it('counts deliveries by consumer and result, and duplicates and stale ones per consumer (S02-AC-026)', async () => {
    const { metrics, hooks } = setup();
    hooks.onDelivered?.(outcome({}));
    hooks.onDelivered?.(outcome({ result: 'DUPLICATE', deliveryCount: 2 }));
    hooks.onDelivered?.(outcome({ result: 'DUPLICATE', deliveryCount: 3 }));
    hooks.onDelivered?.(
      outcome({ consumerKey: 'run-timeline', result: 'STALE', revision: 2, lastRevision: 4 }),
    );
    hooks.onDelivered?.(outcome({ result: 'FAILED', eventType: null, errorName: 'Error' }));

    expect(await linesOf(metrics, 'pos_event_deliveries_total{')).toEqual([
      'pos_event_deliveries_total{consumer="run-board",result="PROCESSED"} 1',
      'pos_event_deliveries_total{consumer="run-board",result="DUPLICATE"} 2',
      'pos_event_deliveries_total{consumer="run-timeline",result="STALE"} 1',
      'pos_event_deliveries_total{consumer="run-board",result="FAILED"} 1',
    ]);
    expect(await linesOf(metrics, 'pos_event_duplicates_total{')).toEqual([
      'pos_event_duplicates_total{consumer="run-board"} 2',
    ]);
    expect(await linesOf(metrics, 'pos_event_stale_ignored_total{')).toEqual([
      'pos_event_stale_ignored_total{consumer="run-timeline"} 1',
    ]);
    expect(
      await linesOf(metrics, 'pos_event_delivery_duration_seconds_sum{consumer="run-board"'),
    ).toEqual([
      'pos_event_delivery_duration_seconds_sum{consumer="run-board",result="PROCESSED"} 0.25',
      'pos_event_delivery_duration_seconds_sum{consumer="run-board",result="DUPLICATE"} 0.5',
      'pos_event_delivery_duration_seconds_sum{consumer="run-board",result="FAILED"} 0.25',
    ]);
  });

  it('logs settled deliveries with allow-listed fields only', () => {
    const { lines, hooks } = setup();
    hooks.onDelivered?.(outcome({ revision: 3 }));
    hooks.onDelivered?.(outcome({ result: 'DUPLICATE', deliveryCount: 2 }));
    hooks.onDelivered?.(outcome({ result: 'STALE', revision: 2, lastRevision: 4 }));
    hooks.onDelivered?.(outcome({ result: 'FAILED', eventType: null, errorName: 'Error' }));

    expect(lines.map((line) => [line.level, line.event])).toEqual([
      ['debug', 'event.delivered'],
      ['info', 'event.duplicate'],
      ['info', 'event.stale_ignored'],
    ]);
    expect(lines[0]?.fields).toEqual({
      consumerKey: 'run-board',
      eventId: 'obx_01JF0000000000000000000001',
      eventType: 'ExecutionStarted',
      tenantId: 'tnt_01JF0000000000000000000009',
      correlationId: 'cor_01JF0000000000000000000002',
      attempt: 1,
      result: 'PROCESSED',
      durationMs: 250,
      revision: 3,
    });
    expect(lines[1]?.fields).toMatchObject({ result: 'DUPLICATE', count: 2 });
    expect(lines[2]?.fields).not.toHaveProperty('lastRevision');
  });

  it('counts every invariant and logs cross-tenant deliveries as security events', () => {
    const { lines, invariants, hooks } = setup();
    hooks.onInvariant?.('delivery.unknown_event', false);
    hooks.onInvariant?.('delivery.tenant_mismatch', true);

    expect(invariants).toEqual(['delivery.unknown_event', 'delivery.tenant_mismatch']);
    expect(lines).toEqual([
      {
        level: 'warn',
        fields: { invariant: 'delivery.tenant_mismatch' },
        event: 'security.invariant_violation',
      },
    ]);
  });
});
