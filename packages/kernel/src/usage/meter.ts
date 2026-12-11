import type { Clock, Instant, TenantId } from '@procedureos/contracts';
import { KernelInvariantError } from '../errors/invariant.js';

/**
 * Per-tenant resource usage (S02-DR-126; S22 §17.1). Each process counts what its tenants use and
 * flushes the counts every 60 s as one structured `tenant.usage` log line per tenant, which S22
 * aggregates. Tenants never become metric labels (S02-AC-040). An in-process timer, not a cron:
 * every instance reports its own share.
 */

export const USAGE_COUNTERS = [
  'commands',
  'queries',
  'jobs',
  'auditRows',
  'outboxEvents',
  'bytesIn',
] as const;
export type UsageCounter = (typeof USAGE_COUNTERS)[number];

/** S02-DR-126. */
export const DEFAULT_USAGE_FLUSH_MS = 60_000;

/** One tenant's usage over one flush window. */
export type TenantUsage = Readonly<Record<UsageCounter, number>> & {
  readonly tenantId: TenantId;
  readonly from: Instant;
  readonly to: Instant;
};

export type UsageMeterOptions = {
  readonly clock: Clock;
  /** Receives every tenant with usage at each flush; a throw loses that window's report only. */
  readonly onFlush: (usage: readonly TenantUsage[]) => void;
  readonly flushIntervalMs?: number;
};

type Counts = Record<UsageCounter, number>;

const zero = (): Counts => ({
  commands: 0,
  queries: 0,
  jobs: 0,
  auditRows: 0,
  outboxEvents: 0,
  bytesIn: 0,
});

export class UsageMeter {
  readonly #clock: Clock;
  readonly #onFlush: (usage: readonly TenantUsage[]) => void;
  readonly #intervalMs: number;
  #counts = new Map<TenantId, Counts>();
  #from: Instant;
  #timer: NodeJS.Timeout | undefined;

  constructor(options: UsageMeterOptions) {
    const intervalMs = options.flushIntervalMs ?? DEFAULT_USAGE_FLUSH_MS;
    if (!Number.isInteger(intervalMs) || intervalMs < 1) {
      throw new KernelInvariantError(
        'usage.invalid_interval',
        'flushIntervalMs must be a positive integer',
      );
    }
    this.#clock = options.clock;
    this.#onFlush = options.onFlush;
    this.#intervalMs = intervalMs;
    this.#from = options.clock.now();
  }

  /** Adds `amount` (a non-negative integer) to a tenant's counter in the current window. */
  record(tenantId: TenantId, counter: UsageCounter, amount = 1): void {
    if (!Number.isInteger(amount) || amount < 0) return;
    let counts = this.#counts.get(tenantId);
    if (counts === undefined) {
      counts = zero();
      this.#counts.set(tenantId, counts);
    }
    counts[counter] += amount;
  }

  /** Ends the current window: reports every tenant with usage and starts a new window. */
  flush(): readonly TenantUsage[] {
    const to = this.#clock.now();
    const from = this.#from;
    const usage = [...this.#counts].map(([tenantId, counts]): TenantUsage => ({
      tenantId,
      from,
      to,
      ...counts,
    }));
    this.#counts = new Map();
    this.#from = to;
    if (usage.length > 0) {
      try {
        this.#onFlush(usage);
      } catch {
        // Telemetry: the window's report is lost, counting goes on.
      }
    }
    return usage;
  }

  /** Flushes every `flushIntervalMs` until {@link UsageMeter.stop}. */
  start(): void {
    if (this.#timer !== undefined) return;
    this.#timer = setInterval(() => {
      this.flush();
    }, this.#intervalMs);
    // Shutdown calls stop(); the timer alone never keeps the process alive.
    this.#timer.unref();
  }

  /** Stops the timer and flushes the last, partial window. */
  stop(): readonly TenantUsage[] {
    clearInterval(this.#timer);
    this.#timer = undefined;
    return this.flush();
  }
}
