/**
 * The log message catalog (S02 design §8.1, S02-DR-120). A log line's `msg` is a literal event
 * name, never text with data in it: `pos/log-literal-message` rejects any other message in source,
 * and the logger replaces a message that is not an event name with `log.invalid_message`.
 */

/** Messages of the kernel and its composition (S02 design §8.1). */
export const KERNEL_LOG_MESSAGES = [
  'http.request',
  'fit.verified',
  'fit.rejected',
  'jwks.refreshed',
  'jwks.refresh_failed',
  'command.succeeded',
  'command.rejected',
  'command.replayed',
  'query.served',
  'security.client_identity_field',
  'security.invariant_violation',
  'security.invalid_event_payload',
  'rate_limit.exceeded',
  'audit.rejection_write_failed',
  'outbox.batch_published',
  'outbox.fanout_failed',
  'event.delivered',
  'event.duplicate',
  'event.stale_ignored',
  'job.started',
  'job.succeeded',
  'job.retry_scheduled',
  'job.dead_lettered',
  'worker.recovered_jobs',
  'worker.shutdown',
  'cron.tick',
  'flag.changed',
  'config.invalid',
  'migration.applied',
  'migration.checksum_mismatch',
  'tenant.usage',
  'ops.action',
  // What the logger writes in place of a message that is not an event name.
  'log.invalid_message',
] as const;
export type KernelLogMessage = (typeof KERNEL_LOG_MESSAGES)[number];

/** Written instead of a message that is not an event name; the message counts as dropped. */
export const INVALID_LOG_MESSAGE: KernelLogMessage = 'log.invalid_message';

/**
 * The shape of every message: two or more dot-separated lower-case segments, e.g.
 * `job.retry_scheduled`; 64 characters at most.
 */
export const LOG_MESSAGE_PATTERN = /^(?=.{3,64}$)[a-z][a-z0-9_]*(?:\.[a-z][a-z0-9_]*)+$/;

/** Whether `value` can be a log message: an event name, not free text. */
export function isLogMessage(value: unknown): value is string {
  return typeof value === 'string' && LOG_MESSAGE_PATTERN.test(value);
}
