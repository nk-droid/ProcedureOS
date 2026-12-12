import type { JobAttempt, JobAttemptResult } from '../jobs/task-wrapper.js';
import type { DeliveryOutcome } from '../outbox/delivery.js';
import type { OutboxBacklog, PublishedBatch } from '../outbox/publisher.js';
import type { CommandSummary } from '../pipeline/command-bus.js';
import type { QuerySummary } from '../query/query-bus.js';
import type { KernelMetrics } from './metrics.js';

/**
 * What each kernel telemetry hook records in the catalog (S02 design §8.2), so every composition
 * counts the same series the same way. Logs stay with the composition's hooks.
 */

const NONE = '';
const seconds = (ms: number): number => ms / 1000;

/** `pos_command_*`, `pos_idempotency_*` and per-stage durations of one finished command. */
export function recordCommand(metrics: KernelMetrics, summary: CommandSummary): void {
  const { command, result } = summary;
  metrics.pos_command_total.inc({
    command,
    result,
    code: summary.code ?? NONE,
    stage: summary.stage ?? NONE,
  });
  metrics.pos_command_duration_seconds.observe({ command, result }, seconds(summary.durationMs));
  if (result === 'REPLAYED') metrics.pos_idempotency_replays_total.inc({ command });
  if (summary.code === 'IDEMPOTENCY_KEY_REUSED') {
    metrics.pos_idempotency_key_reused_total.inc({ command });
  }
  for (const [stage, ms] of Object.entries(summary.stages ?? {})) {
    metrics.pos_command_stage_duration_seconds.observe({ stage }, seconds(ms));
  }
}

/** `pos_query_*` of one finished query. */
export function recordQuery(metrics: KernelMetrics, summary: QuerySummary): void {
  const { query, result } = summary;
  metrics.pos_query_total.inc({ query, result, code: summary.code ?? NONE });
  metrics.pos_query_duration_seconds.observe({ query }, seconds(summary.durationMs));
}

/** `pos_job_pickup_delay_seconds` of an attempt as it starts. */
export function recordJobStarted(metrics: KernelMetrics, attempt: JobAttempt): void {
  metrics.pos_job_pickup_delay_seconds.observe(
    { task: attempt.task },
    seconds(attempt.pickupDelayMs),
  );
}

/** `pos_jobs_*` and `pos_job_duration_seconds` of a finished attempt. */
export function recordJobFinished(metrics: KernelMetrics, result: JobAttemptResult): void {
  const { task } = result;
  metrics.pos_jobs_total.inc({ task, result: result.outcome });
  metrics.pos_job_duration_seconds.observe({ task }, seconds(result.durationMs));
  if (result.outcome === 'RETRY_SCHEDULED') metrics.pos_jobs_retried_total.inc({ task });
  if (result.outcome === 'DEAD_LETTERED') metrics.pos_jobs_dead_lettered_total.inc({ task });
}

/** `pos_event_*` of one delivery attempt. */
export function recordDelivery(metrics: KernelMetrics, outcome: DeliveryOutcome): void {
  const consumer = outcome.consumerKey;
  const labels = { consumer, result: outcome.result };
  metrics.pos_event_deliveries_total.inc(labels);
  metrics.pos_event_delivery_duration_seconds.observe(labels, seconds(outcome.durationMs));
  if (outcome.result === 'DUPLICATE') metrics.pos_event_duplicates_total.inc({ consumer });
  if (outcome.result === 'STALE') metrics.pos_event_stale_ignored_total.inc({ consumer });
}

/** `pos_outbox_*` of a committed publish batch. */
export function recordPublishedBatch(metrics: KernelMetrics, batch: PublishedBatch): void {
  for (const event of batch.published) {
    metrics.pos_outbox_published_total.inc({ event_type: event.eventType });
    metrics.pos_outbox_publish_lag_seconds.observe({}, seconds(event.lagMs));
  }
  for (const failure of batch.failures) {
    metrics.pos_outbox_fanout_failures_total.inc({ event_type: failure.eventType });
  }
}

/** `pos_outbox_pending` and `pos_outbox_oldest_pending_age_seconds` from one backlog read. */
export function recordOutboxBacklog(metrics: KernelMetrics, backlog: OutboxBacklog): void {
  metrics.pos_outbox_pending.set({}, backlog.pending);
  metrics.pos_outbox_oldest_pending_age_seconds.set({}, backlog.oldestAgeSeconds);
}
