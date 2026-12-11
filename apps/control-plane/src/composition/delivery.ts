import type { DeliveryHooks, DeliveryOutcome } from '@procedureos/kernel';
import { Counter, Histogram } from 'prom-client';
import type { Registry } from 'prom-client';
import type { JobLogger } from './jobs.js';

const SECONDS_BUCKETS = [0.005, 0.01, 0.05, 0.1, 0.25, 0.5, 1, 2, 5, 10, 30];

/** The allow-listed log fields of a delivery (S02 design §8.1). */
const deliveryFields = (outcome: DeliveryOutcome) => ({
  consumerKey: outcome.consumerKey,
  eventId: outcome.eventId,
  ...(outcome.eventType === null ? {} : { eventType: outcome.eventType }),
  tenantId: outcome.tenantId,
  correlationId: outcome.correlationId,
  attempt: outcome.attempt,
  result: outcome.result,
  durationMs: outcome.durationMs,
  ...(outcome.revision === undefined ? {} : { revision: outcome.revision }),
  ...(outcome.deliveryCount === undefined ? {} : { count: outcome.deliveryCount }),
});

/**
 * S02 event delivery metrics and logs (S02 design §8.1, §8.2). A failed attempt is only counted
 * here: the runner's job telemetry logs its retry or dead letter. A cross-tenant delivery also logs
 * `security.invariant_violation`.
 */
export function deliveryTelemetry(
  metrics: Registry,
  logger: JobLogger,
  onInvariant: (invariant: string) => void,
): DeliveryHooks {
  const deliveries = new Counter({
    name: 'pos_event_deliveries_total',
    help: 'Event delivery attempts, by consumer and result.',
    labelNames: ['consumer', 'result'],
    registers: [metrics],
  });
  const duration = new Histogram({
    name: 'pos_event_delivery_duration_seconds',
    help: 'Event delivery attempt duration, by consumer and result.',
    labelNames: ['consumer', 'result'],
    buckets: SECONDS_BUCKETS,
    registers: [metrics],
  });
  const duplicates = new Counter({
    name: 'pos_event_duplicates_total',
    help: 'Deliveries of an event the consumer had already received, by consumer.',
    labelNames: ['consumer'],
    registers: [metrics],
  });
  const stale = new Counter({
    name: 'pos_event_stale_ignored_total',
    help: 'Deliveries ignored for a revision at or below the last one processed, by consumer.',
    labelNames: ['consumer'],
    registers: [metrics],
  });

  return {
    onDelivered: (outcome) => {
      const labels = { consumer: outcome.consumerKey, result: outcome.result };
      deliveries.inc(labels);
      duration.observe(labels, outcome.durationMs / 1000);
      switch (outcome.result) {
        case 'PROCESSED':
          // The runner logs `job.succeeded` for the same attempt at info.
          logger.debug({ ...deliveryFields(outcome) }, 'event.delivered');
          return;
        case 'DUPLICATE':
          duplicates.inc({ consumer: outcome.consumerKey });
          logger.info({ ...deliveryFields(outcome) }, 'event.duplicate');
          return;
        case 'STALE':
          stale.inc({ consumer: outcome.consumerKey });
          logger.info({ ...deliveryFields(outcome) }, 'event.stale_ignored');
          return;
        case 'FAILED':
          return;
      }
    },
    onInvariant: (invariant, security) => {
      onInvariant(invariant);
      if (security) logger.warn({ invariant }, 'security.invariant_violation');
    },
  };
}
