import { CronRegistry, KERNEL_CRONS, registerKernelMaintenance } from '@procedureos/kernel';
import type {
  CronHooks,
  Database,
  MaintenanceHooks,
  PurgeResult,
  PurgeTarget,
  TaskRegistry,
} from '@procedureos/kernel';
import type { Clock } from '@procedureos/contracts';
import { Counter, Gauge } from 'prom-client';
import type { Registry } from 'prom-client';
import type { JobLogger } from '../../composition/jobs.js';

/**
 * The worker's kernel cron items and their telemetry (T02-036, T02-037; S02 design §5.12, §8):
 * `kernel.partitions.ensure`, `kernel.workers.sweep` and the retention purges, registered with the
 * module tasks before the registries are sealed.
 */

export type MaintenanceTelemetry = {
  readonly maintenance: MaintenanceHooks;
  readonly cron: CronHooks;
};

const PURGE_TASKS: Readonly<Record<PurgeTarget, string>> = {
  idempotency_records: KERNEL_CRONS.idempotencyPurge,
  outbox_events: KERNEL_CRONS.outboxPurge,
  inbound_events: KERNEL_CRONS.inboundPurge,
  dead_letter_items: KERNEL_CRONS.dlqPurge,
};

const purgeResult = (result: PurgeResult) => {
  if (result.contended) return 'CONTENDED';
  return result.complete ? 'COMPLETE' : 'PARTIAL';
};

/**
 * `pos_worker_recovered_jobs_total`, `pos_cron_executions_total{key}` (bounded by the cron
 * registry), `pos_audit_default_partition_rows`, and the `worker.recovered_jobs`, `cron.tick` and
 * maintenance logs.
 */
export function maintenanceTelemetry(metrics: Registry, logger: JobLogger): MaintenanceTelemetry {
  const recovered = new Counter({
    name: 'pos_worker_recovered_jobs_total',
    help: 'Jobs released by the crash-recovery sweeper after their worker died.',
    registers: [metrics],
  });
  const executions = new Counter({
    name: 'pos_cron_executions_total',
    help: 'Cron ticks whose job started, by cron key.',
    labelNames: ['key'],
    registers: [metrics],
  });
  const defaultRows = new Gauge({
    name: 'pos_audit_default_partition_rows',
    help: 'Rows in the DEFAULT audit partition (capped at 100,000); any row needs an operator.',
    registers: [metrics],
  });

  return {
    maintenance: {
      onSweep: (result) => {
        if (result.recoveredJobs === 0 && result.runnerIds.length === 0) return;
        recovered.inc(result.recoveredJobs);
        logger.warn({ count: result.recoveredJobs, result: 'RECOVERED' }, 'worker.recovered_jobs');
      },
      onPartitions: (result) => {
        defaultRows.set(result.defaultRows);
        if (result.defaultRows > 0) {
          logger.warn(
            { count: result.defaultRows, result: 'DEFAULT_PARTITION_USED' },
            'maintenance.partitions',
          );
        } else {
          logger.info({ count: result.created, result: 'ENSURED' }, 'maintenance.partitions');
        }
      },
      onPurge: (result) => {
        logger.info(
          {
            task: PURGE_TASKS[result.target],
            count: result.deleted,
            durationMs: result.durationMs,
            result: purgeResult(result),
          },
          'maintenance.purged',
        );
      },
    },
    cron: {
      onTick: (tick) => {
        executions.inc({ key: tick.key });
        logger.info(
          {
            task: tick.task,
            jobKey: tick.jobKey,
            correlationId: tick.correlationId,
            result: tick.backfilled ? 'BACKFILLED' : 'STARTED',
          },
          'cron.tick',
        );
      },
      onSkipped: (skip) => {
        // S02-DR-090 edge case: ticks missed while no worker ran are not run (backfill 0).
        logger.warn(
          { task: skip.task, jobKey: `cron:${skip.key}`, count: skip.missed, result: 'SKIPPED' },
          'cron.tick',
        );
      },
    },
  };
}

/**
 * Registers the kernel's maintenance tasks in `tasks` and returns the cron registry with their
 * cron items; module crons register in it before it is sealed.
 */
export function composeMaintenance(deps: {
  readonly tasks: TaskRegistry;
  readonly db: Database;
  readonly clock: Clock;
  readonly hooks: MaintenanceHooks;
}): CronRegistry {
  const crons = new CronRegistry();
  registerKernelMaintenance(deps.tasks, crons, {
    db: deps.db,
    clock: deps.clock,
    hooks: deps.hooks,
  });
  return crons;
}
