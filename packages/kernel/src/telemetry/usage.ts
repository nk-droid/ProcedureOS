import type { Instant, TenantId } from '@procedureos/contracts';
import type { JobHooks } from '../jobs/task-wrapper.js';
import type { OutboxPublisherHooks } from '../outbox/publisher.js';
import type { CommandBusHooks } from '../pipeline/command-bus.js';
import type { QueryBusHooks } from '../query/query-bus.js';
import type { TenantUsage, UsageMeter } from '../usage/meter.js';

/**
 * Per-tenant usage telemetry (S02-DR-126; T02-042): the kernel's hooks feed a {@link UsageMeter},
 * whose 60 s flushes become one `tenant.usage` log line per tenant for S22 to aggregate. The
 * tenant is a log field here, as the S02 log allow-list permits (design §8.1); it never becomes a
 * metric label or a span attribute (S02-AC-040). A line names the tenant, the window and the
 * counts, nothing else: no command, query or task names, no principals, no values.
 */

/** The fields of a `tenant.usage` line, all on the kernel log allow-list. */
export type TenantUsageFields = {
  readonly tenantId: TenantId;
  readonly from: Instant;
  readonly to: Instant;
  readonly commands: number;
  readonly queries: number;
  readonly jobs: number;
  readonly auditRows: number;
  readonly outboxEvents: number;
  readonly bytesIn: number;
};

/** One tenant's window as its `tenant.usage` line fields, picked one by one. */
export function tenantUsageFields(usage: TenantUsage): TenantUsageFields {
  return {
    tenantId: usage.tenantId,
    from: usage.from,
    to: usage.to,
    commands: usage.commands,
    queries: usage.queries,
    jobs: usage.jobs,
    auditRows: usage.auditRows,
    outboxEvents: usage.outboxEvents,
    bytesIn: usage.bytesIn,
  };
}

/** What {@link logTenantUsage} needs of a logger. */
export type UsageLogger = { info(fields: TenantUsageFields, msg: 'tenant.usage'): void };

/** A meter `onFlush` that logs each tenant's window as one `tenant.usage` line. */
export function logTenantUsage(logger: UsageLogger): (usage: readonly TenantUsage[]) => void {
  return (usage) => {
    for (const tenant of usage) logger.info({ ...tenantUsageFields(tenant) }, 'tenant.usage');
  };
}

/** What the metering hooks need of a {@link UsageMeter}. */
export type UsageRecorder = Pick<UsageMeter, 'record'>;

/** `hooks` that also count each command, and the audit rows it wrote, for its tenant. */
export function meteredCommandHooks(hooks: CommandBusHooks, usage: UsageRecorder): CommandBusHooks {
  return {
    ...hooks,
    onCompleted: (summary) => {
      hooks.onCompleted?.(summary);
      usage.record(summary.tenantId, 'commands');
      usage.record(summary.tenantId, 'auditRows', summary.auditRows);
    },
  };
}

/** `hooks` that also count each tenant query, and its `READ` audit row, for its tenant. */
export function meteredQueryHooks(hooks: QueryBusHooks, usage: UsageRecorder): QueryBusHooks {
  return {
    ...hooks,
    onCompleted: (summary) => {
      hooks.onCompleted?.(summary);
      if (summary.tenantId === null) return;
      usage.record(summary.tenantId, 'queries');
      usage.record(summary.tenantId, 'auditRows', summary.auditRows);
    },
  };
}

/** `hooks` that also count each tenant job attempt for its tenant. */
export function meteredJobHooks<H extends JobHooks>(hooks: H, usage: UsageRecorder): H {
  return {
    ...hooks,
    onAttemptStarted: (attempt) => {
      hooks.onAttemptStarted?.(attempt);
      if (attempt.tenantId !== null) usage.record(attempt.tenantId, 'jobs');
    },
  };
}

/** `hooks` that also count each published outbox event for its tenant. */
export function meteredOutboxHooks(
  hooks: OutboxPublisherHooks,
  usage: UsageRecorder,
): OutboxPublisherHooks {
  return {
    ...hooks,
    onBatch: (batch) => {
      hooks.onBatch?.(batch);
      for (const event of batch.published) usage.record(event.tenantId, 'outboxEvents');
    },
  };
}
