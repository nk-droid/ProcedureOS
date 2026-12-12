import { MAX_FANOUT_ATTEMPTS, recordPublishedBatch } from '@procedureos/kernel';
import type { FanoutFailure, OutboxPublisher, OutboxPublisherHooks } from '@procedureos/kernel';
import type { MetricRecorder } from '../kernel/metrics.js';
import type { JobLogger } from './jobs.js';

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
  metrics: MetricRecorder,
  logger: JobLogger,
  onInvariant: (invariant: string) => void,
): OutboxPublisherHooks {
  return {
    onBatch: (batch) => {
      metrics.record((m) => {
        recordPublishedBatch(m, batch);
      });
      for (const failure of batch.failures) {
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
  metrics: MetricRecorder,
  publisher: Pick<OutboxPublisher, 'heartbeatAgeMs'>,
): void {
  metrics.record((m) => {
    const gauge = m.pos_publisher_heartbeat_age_seconds;
    gauge.onCollect(() => {
      const age = publisher.heartbeatAgeMs();
      gauge.set({}, age === null ? Number.POSITIVE_INFINITY : age / 1000);
    });
  });
}
