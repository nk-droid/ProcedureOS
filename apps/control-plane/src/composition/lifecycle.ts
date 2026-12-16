import { GracefulShutdown, UsageMeter, logTenantUsage } from '@procedureos/kernel';
import type { ShutdownEvent, ShutdownStep, UsageRecorder } from '@procedureos/kernel';
import type { Clock } from '@procedureos/contracts';
import type { ReadinessCheck } from '../kernel/http/admin-server.js';
import type { RouteDispatcher } from '../kernel/http/dispatch.js';
import type { JobLogger } from './jobs.js';

// The kernel's metering of job attempts and published events (T02-042).
export { meteredJobHooks, meteredOutboxHooks } from '@procedureos/kernel';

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
export function usageMeter(clock: Clock, logger: Pick<JobLogger, 'info'>): UsageMeter {
  return new UsageMeter({ clock, onFlush: logTenantUsage(logger) });
}

/**
 * `dispatcher` that also counts, for the tenant of each bound request, the bytes of the body it
 * dispatches (`bytesIn`, S02-DR-126): the accepted JSON value as serialized, i.e. without the
 * client's insignificant whitespace. The route has read and checked the body by then; a request
 * refused before dispatch (S1, an unknown name, an oversized body) counts nothing.
 */
export function meteredDispatcher(
  dispatcher: RouteDispatcher,
  usage: UsageRecorder,
): RouteDispatcher {
  return {
    describe: (name) => dispatcher.describe(name),
    dispatch: (input) => {
      if (input.built.bound && input.body !== undefined) {
        const bytes = Buffer.byteLength(JSON.stringify(input.body), 'utf8');
        usage.record(input.built.context.tenantId, 'bytesIn', bytes);
      }
      return dispatcher.dispatch(input);
    },
  };
}
