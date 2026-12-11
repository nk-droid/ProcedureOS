import { MAX_FANOUT_ATTEMPTS } from '@procedureos/kernel';
import type {
  FanoutFailure,
  OutboxDeadLetterSink,
  OutboxPublisher,
  OutboxPublisherHooks,
} from '@procedureos/kernel';
import { Counter, Gauge, Histogram } from 'prom-client';
import type { Registry } from 'prom-client';
import type { JobLogger } from './jobs.js';

/**
 * Interim dead-letter sink until T02-035 (`dead_letter_items`). A dead-lettered fan-out loses
 * nothing meanwhile: its outbox row keeps `DEAD_LETTERED`, the attempts and `last_error_code`, next
 * to the `SYSTEM` audit row, so T02-035 can create the `OUTBOX_FANOUT` items from those rows.
 */
export const OUTBOX_ROW_DEAD_LETTERS: OutboxDeadLetterSink = {
  deadLetterEvent: () => Promise.resolve(),
};

const LAG_BUCKETS = [0.01, 0.05, 0.1, 0.25, 0.5, 1, 2, 5, 10, 30, 60, 300];

/** The allow-listed log fields of a failed fan-out (S02 design §8.1). */
const failureFields = (failure: FanoutFailure) => ({
  eventId: failure.eventId,
  eventType: failure.eventType,
  tenantId: failure.tenantId,
  correlationId: failure.correlationId,
  attempt: failure.attempts,
  maxAttempts: MAX_FANOUT_ATTEMPTS,
  code: failure.errorCode,
  result: failure.outcome,
  ...(failure.handoffErrorCode === undefined ? {} : { reason: failure.handoffErrorCode }),
});

/** S02 outbox metrics and logs (S02 design §8.1, §8.2). */
export function outboxTelemetry(
  metrics: Registry,
  logger: JobLogger,
  onInvariant: (invariant: string) => void,
): OutboxPublisherHooks {
  const published = new Counter({
    name: 'pos_outbox_published_total',
    help: 'Outbox events published to their subscribers, by event type.',
    labelNames: ['event_type'],
    registers: [metrics],
  });
  const failures = new Counter({
    name: 'pos_outbox_fanout_failures_total',
    help: 'Outbox fan-outs that failed and were retried or dead-lettered, by event type.',
    labelNames: ['event_type'],
    registers: [metrics],
  });
  const lag = new Histogram({
    name: 'pos_outbox_publish_lag_seconds',
    help: 'Time from an outbox insert to its publication.',
    buckets: LAG_BUCKETS,
    registers: [metrics],
  });

  return {
    onBatch: (batch) => {
      for (const event of batch.published) {
        published.inc({ event_type: event.eventType });
        lag.observe(event.lagMs / 1000);
      }
      for (const failure of batch.failures) {
        failures.inc({ event_type: failure.eventType });
        if (failure.invariant !== undefined) onInvariant(failure.invariant);
        switch (failure.outcome) {
          case 'RETRY_SCHEDULED':
            logger.warn({ ...failureFields(failure) }, 'outbox.fanout_failed');
            break;
          case 'DEAD_LETTERED':
          case 'DEAD_LETTER_FAILED':
            logger.error({ ...failureFields(failure) }, 'outbox.fanout_failed');
        }
      }
      logger.debug(
        {
          count: batch.published.length,
          durationMs: batch.durationMs,
          result: batch.isolated ? 'ISOLATED' : 'BATCHED',
        },
        'outbox.batch_published',
      );
    },
    onBatchFailed: (failure) => {
      if (failure.invariant !== undefined) onInvariant(failure.invariant);
      // The rows are untouched; the loop tries again after its pause.
      logger.warn({ code: failure.code, reason: failure.errorName }, 'outbox.batch_failed');
    },
    onListener: (event) => {
      switch (event.type) {
        case 'listening':
          logger.info(
            { result: event.reconnected ? 'RECONNECTED' : 'CONNECTED' },
            'outbox.listener',
          );
          return;
        case 'lost':
          logger.warn({ result: 'LOST', reason: event.errorName }, 'outbox.listener');
          return;
        case 'connect_failed':
          logger.warn(
            { result: 'CONNECT_FAILED', attempt: event.attempt, reason: event.errorName },
            'outbox.listener',
          );
      }
    },
  };
}

/** `pos_publisher_heartbeat_age_seconds`, read at scrape time; `+Inf` before the first batch. */
export function publisherHeartbeatGauge(
  metrics: Registry,
  publisher: Pick<OutboxPublisher, 'heartbeatAgeMs'>,
): Gauge {
  return new Gauge({
    name: 'pos_publisher_heartbeat_age_seconds',
    help: 'Seconds since the outbox publisher last committed a batch.',
    registers: [metrics],
    collect() {
      const age = publisher.heartbeatAgeMs();
      this.set(age === null ? Number.POSITIVE_INFINITY : age / 1000);
    },
  });
}
