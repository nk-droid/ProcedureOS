import { recordDelivery } from '@procedureos/kernel';
import type { DeliveryHooks, DeliveryOutcome } from '@procedureos/kernel';
import type { MetricRecorder } from '../kernel/metrics.js';
import type { JobLogger } from './jobs.js';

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
  metrics: MetricRecorder,
  logger: JobLogger,
  onInvariant: (invariant: string) => void,
): DeliveryHooks {
  return {
    onDelivered: (outcome) => {
      metrics.record((m) => {
        recordDelivery(m, outcome);
      });
      switch (outcome.result) {
        case 'PROCESSED':
          // The runner logs `job.succeeded` for the same attempt at info.
          logger.debug({ ...deliveryFields(outcome) }, 'event.delivered');
          return;
        case 'DUPLICATE':
          logger.info({ ...deliveryFields(outcome) }, 'event.duplicate');
          return;
        case 'STALE':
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
