import {
  MAX_FANOUT_ATTEMPTS,
  recordOutboxBacklog,
  recordPublishedBatch,
} from '@procedureos/kernel';
import type {
  FanoutFailure,
  OutboxBacklog,
  OutboxPublisher,
  OutboxPublisherHooks,
} from '@procedureos/kernel';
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

/** How often the worker reads the outbox backlog: about one scrape interval. */
export const OUTBOX_BACKLOG_PROBE_MS = 15_000;

export type OutboxBacklogProbeOptions = {
  readonly metrics: MetricRecorder;
  readonly read: () => Promise<OutboxBacklog>;
  readonly logger: Pick<JobLogger, 'warn'>;
  readonly intervalMs?: number;
};

/**
 * `pos_outbox_pending` and `pos_outbox_oldest_pending_age_seconds` (S02 design §8.2), read on a
 * timer rather than at scrape, so scrapes never reach the database. Reads never overlap; a failed
 * read keeps the last values.
 */
export class OutboxBacklogProbe {
  readonly #options: OutboxBacklogProbeOptions;
  #timer: NodeJS.Timeout | undefined;
  #reading: Promise<void> | undefined;

  constructor(options: OutboxBacklogProbeOptions) {
    this.#options = options;
  }

  /** Reads now, then every interval. Idempotent. */
  start(): void {
    if (this.#timer !== undefined) return;
    this.#timer = setInterval(() => {
      void this.probe();
    }, this.#options.intervalMs ?? OUTBOX_BACKLOG_PROBE_MS);
    // Shutdown calls stop(); the timer alone never keeps the process alive.
    this.#timer.unref();
    void this.probe();
  }

  /** One read; a read in progress is joined, not repeated. Never rejects. */
  probe(): Promise<void> {
    this.#reading ??= this.#read().finally(() => {
      this.#reading = undefined;
    });
    return this.#reading;
  }

  /** Stops the timer and waits for a read in progress, before the pools close. */
  async stop(): Promise<void> {
    clearInterval(this.#timer);
    await this.#reading;
  }

  async #read(): Promise<void> {
    const { metrics, read, logger } = this.#options;
    try {
      const backlog = await read();
      metrics.record((m) => {
        recordOutboxBacklog(m, backlog);
      });
    } catch (error) {
      logger.warn(
        { reason: error instanceof Error ? error.name : 'unknown' },
        'outbox.backlog_unavailable',
      );
    }
  }
}
