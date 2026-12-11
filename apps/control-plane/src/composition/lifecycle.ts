import { GracefulShutdown, UsageMeter } from '@procedureos/kernel';
import type {
  JobHooks,
  OutboxPublisherHooks,
  ShutdownEvent,
  ShutdownStep,
  TenantUsage,
} from '@procedureos/kernel';
import type { Clock } from '@procedureos/contracts';
import type { ReadinessCheck } from '../kernel/http/admin-server.js';
import type { JobLogger } from './jobs.js';

/**
 * Process lifecycle for both roles (T02-037; S02 design §5.12): the SIGTERM sequence with its logs,
 * and the per-tenant usage counters flushed as `tenant.usage` (T02-036; S02-DR-126).
 */

/** The api drains in-flight requests this long, then closes their connections (§5.12). */
export const API_DRAIN_MS = 10_000;
/** Time after the drain or grace for closing pools before the sequence gives up and exits 1. */
export const SHUTDOWN_MARGIN_MS = 5_000;

type ShutdownLog = { readonly level: 'info' | 'warn' | 'error'; readonly fields: object };

/** The level and allow-listed fields of a shutdown log line. */
export function shutdownLog(event: ShutdownEvent): ShutdownLog {
  switch (event.type) {
    case 'started':
      return { level: 'info', fields: { signal: event.signal, result: 'STARTED' } };
    case 'step_failed':
      return {
        level: 'error',
        fields: { stage: event.step, reason: event.errorName, result: 'FAILED' },
      };
    case 'completed':
      return {
        level: event.exitCode === 0 ? 'info' : 'error',
        fields: {
          signal: event.signal,
          durationMs: event.durationMs,
          code: String(event.exitCode),
          result: 'COMPLETED',
        },
      };
    case 'forced':
      return { level: 'warn', fields: { signal: event.signal, result: 'FORCED' } };
    case 'deadline_exceeded':
      return {
        level: 'error',
        fields: {
          signal: event.signal,
          stage: event.step,
          durationMs: event.durationMs,
          result: 'DEADLINE_EXCEEDED',
        },
      };
  }
}

/** `worker.shutdown` logs of the worker's sequence. */
export function workerShutdownTelemetry(logger: JobLogger): (event: ShutdownEvent) => void {
  return (event) => {
    const { level, fields } = shutdownLog(event);
    logger[level](fields, 'worker.shutdown');
  };
}

/** `process.shutdown` logs of the api's sequence. */
export function apiShutdownTelemetry(logger: JobLogger): (event: ShutdownEvent) => void {
  return (event) => {
    const { level, fields } = shutdownLog(event);
    logger[level](fields, 'process.shutdown');
  };
}

/** The process's shutdown sequence on SIGTERM/SIGINT; exits through `process.exit`. */
export function processShutdown(deps: {
  readonly steps: readonly ShutdownStep[];
  readonly deadlineMs: number;
  readonly onEvent: (event: ShutdownEvent) => void;
}): GracefulShutdown {
  return new GracefulShutdown({
    ...deps,
    exit: (code) => {
      process.exit(code);
    },
  }).listen(process);
}

/** Fails from the first SIGTERM on, while the process drains (S02-DR-092). */
export function shutdownReadinessCheck(lifecycle: { readonly accepting: boolean }): ReadinessCheck {
  return { name: 'accepting', check: () => Promise.resolve(lifecycle.accepting) };
}

/** Runs every stop concurrently and waits for all of them; fails if any failed. */
export async function stopAll(stops: readonly (() => Promise<void>)[]): Promise<void> {
  const results = await Promise.allSettled(stops.map((stop) => stop()));
  const failures = results.flatMap((result) =>
    result.status === 'rejected' ? [result.reason as unknown] : [],
  );
  if (failures.length > 0) throw new AggregateError(failures, 'a stop failed');
}

/** What {@link drain} needs of a Fastify instance. */
export type DrainableServer = {
  close(): Promise<undefined>;
  readonly server: { closeAllConnections(): void };
};

/**
 * Closes `app`: no new connections, in-flight requests finish; after `drainMs` the connections
 * still open are closed.
 */
export async function drain(app: DrainableServer, drainMs: number): Promise<void> {
  const timer = setTimeout(() => {
    app.server.closeAllConnections();
  }, drainMs);
  try {
    await app.close();
  } finally {
    clearTimeout(timer);
  }
}

/** Usage meter whose flushes are `tenant.usage` logs, never metric labels (S02-DR-126). */
export function usageMeter(clock: Clock, logger: JobLogger): UsageMeter {
  return new UsageMeter({
    clock,
    onFlush: (usage: readonly TenantUsage[]) => {
      for (const tenant of usage) logger.info({ ...tenant }, 'tenant.usage');
    },
  });
}

/** `hooks` that also count each tenant job attempt in `usage`. */
export function meteredJobHooks<H extends JobHooks>(hooks: H, usage: UsageMeter): H {
  return {
    ...hooks,
    onAttemptStarted: (attempt) => {
      hooks.onAttemptStarted?.(attempt);
      if (attempt.tenantId !== null) usage.record(attempt.tenantId, 'jobs');
    },
  };
}

/** `hooks` that also count each published outbox event in `usage`. */
export function meteredOutboxHooks(
  hooks: OutboxPublisherHooks,
  usage: UsageMeter,
): OutboxPublisherHooks {
  return {
    ...hooks,
    onBatch: (batch) => {
      hooks.onBatch?.(batch);
      for (const event of batch.published) usage.record(event.tenantId, 'outboxEvents');
    },
  };
}
