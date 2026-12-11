import type { Clock } from '@procedureos/contracts';
import { z } from 'zod';
import type { Database } from '../db/tx.js';
import { defineCron } from '../jobs/cron.js';
import type { CronDefinition, CronRegistry } from '../jobs/cron.js';
import { defineTask } from '../jobs/define-task.js';
import type { AnyTaskDefinition, TaskRegistry } from '../jobs/define-task.js';
import { WorkerSweeper } from '../jobs/sweeper.js';
import type { SweepResult } from '../jobs/sweeper.js';
import { ensureAuditPartitions } from './partitions.js';
import type { PartitionsResult } from './partitions.js';
import { purgeExpired } from './purge.js';
import type { PurgeResult, PurgeTarget } from './purge.js';

/**
 * The kernel's own cron tasks (S02 design §5.12): `PLATFORM` tasks on the worker, run as
 * `pos_kernel`. Daily and hourly items backfill a run missed while no worker ran; the every-minute
 * sweep does not (the next tick comes anyway).
 *
 * | Cron | Schedule (UTC) | Does |
 * | --- | --- | --- |
 * | `kernel.partitions.ensure` | 02:00 daily | audit partitions for 3 future months (S02-DR-070) |
 * | `kernel.workers.sweep` | every minute | releases dead runners' jobs (S02-DR-093) |
 * | `kernel.idempotency.purge` | hourly at :07 | expired `P7D` records (S02-DR-045) |
 * | `kernel.outbox.purge` | hourly at :17 | `PUBLISHED` rows after 7 days (S02-DR-097) |
 * | `kernel.inbound.purge` | 03:20 daily | settled and closed rows after 30 days (S02-DR-098) |
 * | `kernel.dlq.purge` | 03:40 daily | closed dead-letter items after 90 days (§3.5) |
 */

export const KERNEL_CRONS = {
  partitions: 'kernel.partitions.ensure',
  sweep: 'kernel.workers.sweep',
  idempotencyPurge: 'kernel.idempotency.purge',
  outboxPurge: 'kernel.outbox.purge',
  inboundPurge: 'kernel.inbound.purge',
  dlqPurge: 'kernel.dlq.purge',
} as const;

const HOUR_MS = 60 * 60 * 1000;

/** Telemetry: metrics and logs are the composition's choice. */
export type MaintenanceHooks = {
  readonly onPartitions?: (result: PartitionsResult) => void;
  readonly onSweep?: (result: SweepResult) => void;
  readonly onPurge?: (result: PurgeResult) => void;
};

export type KernelMaintenanceOptions = {
  readonly db: Database;
  readonly clock: Clock;
  /** Default: a sweeper on `db` with the 60 s stale-lock threshold. */
  readonly sweeper?: WorkerSweeper;
  readonly hooks?: MaintenanceHooks;
};

export type KernelMaintenance = {
  readonly tasks: readonly AnyTaskDefinition[];
  readonly crons: readonly CronDefinition[];
};

const NoPayload = z.strictObject({});

/** The kernel's maintenance tasks and their cron items. */
export function kernelMaintenance(options: KernelMaintenanceOptions): KernelMaintenance {
  const { db, clock, hooks } = options;
  const sweeper = options.sweeper ?? new WorkerSweeper({ db, clock });
  const report = <T>(hook: ((result: T) => void) | undefined, result: T) => {
    try {
      hook?.(result);
    } catch {
      // Telemetry never fails a maintenance run.
    }
  };
  const purgeTask = (key: string, target: PurgeTarget) =>
    defineTask({
      key,
      payload: NoPayload,
      scope: 'PLATFORM',
      maxAttempts: 3,
      backoff: { baseMs: 5_000, capMs: 60_000 },
      timeoutMs: 300_000,
      handler: async (ctx) => {
        report(hooks?.onPurge, await purgeExpired(db, clock, target, { signal: ctx.signal }));
      },
    });

  const tasks: AnyTaskDefinition[] = [
    defineTask({
      key: KERNEL_CRONS.partitions,
      payload: NoPayload,
      scope: 'PLATFORM',
      maxAttempts: 3,
      backoff: { baseMs: 5_000, capMs: 60_000 },
      timeoutMs: 60_000,
      handler: async (ctx) => {
        report(hooks?.onPartitions, await ensureAuditPartitions(db, { signal: ctx.signal }));
      },
    }),
    defineTask({
      key: KERNEL_CRONS.sweep,
      payload: NoPayload,
      scope: 'PLATFORM',
      // The next tick is a minute away; one quick retry covers a blip.
      maxAttempts: 2,
      backoff: { baseMs: 1_000, capMs: 10_000 },
      timeoutMs: 30_000,
      handler: async (ctx) => {
        report(hooks?.onSweep, await sweeper.sweep(ctx.signal));
      },
    }),
    purgeTask(KERNEL_CRONS.idempotencyPurge, 'idempotency_records'),
    purgeTask(KERNEL_CRONS.outboxPurge, 'outbox_events'),
    purgeTask(KERNEL_CRONS.inboundPurge, 'inbound_events'),
    purgeTask(KERNEL_CRONS.dlqPurge, 'dead_letter_items'),
  ];
  const crons = [
    defineCron({
      key: KERNEL_CRONS.partitions,
      schedule: '0 2 * * *',
      task: KERNEL_CRONS.partitions,
      backfillPeriodMs: 24 * HOUR_MS,
    }),
    defineCron({ key: KERNEL_CRONS.sweep, schedule: '* * * * *', task: KERNEL_CRONS.sweep }),
    defineCron({
      key: KERNEL_CRONS.idempotencyPurge,
      schedule: '7 * * * *',
      task: KERNEL_CRONS.idempotencyPurge,
      backfillPeriodMs: HOUR_MS,
    }),
    defineCron({
      key: KERNEL_CRONS.outboxPurge,
      schedule: '17 * * * *',
      task: KERNEL_CRONS.outboxPurge,
      backfillPeriodMs: HOUR_MS,
    }),
    defineCron({
      key: KERNEL_CRONS.inboundPurge,
      schedule: '20 3 * * *',
      task: KERNEL_CRONS.inboundPurge,
      backfillPeriodMs: 24 * HOUR_MS,
    }),
    defineCron({
      key: KERNEL_CRONS.dlqPurge,
      schedule: '40 3 * * *',
      task: KERNEL_CRONS.dlqPurge,
      backfillPeriodMs: 24 * HOUR_MS,
    }),
  ];
  return { tasks: Object.freeze(tasks), crons: Object.freeze(crons) };
}

/** Registers the kernel's maintenance tasks and crons before the registries are sealed. */
export function registerKernelMaintenance(
  tasks: TaskRegistry,
  crons: CronRegistry,
  options: KernelMaintenanceOptions,
): void {
  const maintenance = kernelMaintenance(options);
  for (const task of maintenance.tasks) tasks.register(task);
  for (const cron of maintenance.crons) crons.register(cron);
}
