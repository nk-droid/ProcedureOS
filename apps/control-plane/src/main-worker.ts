import {
  AuditPayloadRegistry,
  Database,
  JobRunner,
  KernelAuditWriter,
  KernelJobScheduler,
  SystemClock,
  TaskRegistry,
  UlidGenerator,
  loadConfigOrExit,
} from '@procedureos/kernel';
import { Counter, Registry, collectDefaultMetrics } from 'prom-client';
import { NO_DEAD_LETTERS_YET, jobTelemetry } from './composition/jobs.js';
import { buildAdminServer, workerReadinessChecks } from './kernel/http/admin-server.js';
import { createLogger } from './kernel/logging.js';

/**
 * `worker` role entry point (D-21; S02-DR-091). Runs the Graphile Worker runner over the task
 * registry; no module registers a task yet. The outbox publisher, crash-recovery sweeper and cron
 * (T02-036, T02-037) and the dead-letter store (T02-035) join here.
 */
async function main(): Promise<void> {
  const config = loadConfigOrExit('worker', process.env);
  const logger = createLogger({ level: config.LOG_LEVEL });
  const clock = new SystemClock({
    onRegression: (regressionMs) => {
      logger.warn({ regressionMs }, 'clock.regressed');
    },
  });
  const ids = new UlidGenerator();

  const metrics = new Registry();
  collectDefaultMetrics({ register: metrics });
  const invariantViolations = new Counter({
    name: 'pos_kernel_invariant_violations_total',
    help: 'Kernel invariant violations (code defects), by invariant.',
    labelNames: ['invariant'],
    registers: [metrics],
  });

  const db = new Database(config, {
    onPoolError: (pool, error) => {
      logger.error({ pool, errorName: error.name }, 'db.pool_error');
    },
  });

  // Module tasks register here before the registry is sealed; the scheduler and runner share it.
  const tasks = new TaskRegistry().seal();
  const telemetry = jobTelemetry(metrics, logger, (invariant) => {
    invariantViolations.inc({ invariant });
  });
  const runner = new JobRunner({
    db,
    scheduler: new KernelJobScheduler({ tasks, ids }),
    audit: new KernelAuditWriter({
      clock,
      ids,
      payloads: new AuditPayloadRegistry(),
      strictPayloads: config.POS_ENV === 'local' || config.POS_ENV === 'dev',
      onPlatformEvent: (action) => {
        logger.info({ reason: action }, 'audit.platform_event');
      },
    }),
    deadLetters: NO_DEAD_LETTERS_YET,
    clock,
    environment: config.environment,
    hooks: telemetry,
    pools: config,
    tasks,
    concurrency: config.WORKER_CONCURRENCY,
    shutdownAbortTimeoutMs: config.WORKER_SHUTDOWN_GRACE_MS,
    onRunnerLog: telemetry.onRunnerLog,
    onPoolError: (error) => {
      logger.error({ pool: 'worker', errorName: error.name }, 'db.pool_error');
    },
  });

  const admin = buildAdminServer({
    checks: workerReadinessChecks({
      db,
      runner,
      expectedMigrationHead: config.POS_EXPECTED_MIGRATION_HEAD,
    }),
    metrics,
    logger,
  });

  let shuttingDown = false;
  const shutdown = (signal: string): void => {
    if (shuttingDown) process.exit(1);
    shuttingDown = true;
    logger.info({ signal }, 'worker.shutdown');
    runner
      .stop()
      .then(() => admin.close())
      .then(() => db.end())
      .then(
        () => process.exit(0),
        () => process.exit(1),
      );
  };
  process.on('SIGTERM', () => {
    shutdown('SIGTERM');
  });
  process.on('SIGINT', () => {
    shutdown('SIGINT');
  });

  await admin.listen({ host: '0.0.0.0', port: config.POS_ADMIN_PORT });
  await runner.start();
  logger.info(
    {
      env: config.POS_ENV,
      forgeEnvironment: config.environment,
      instanceId: config.POS_INSTANCE_ID,
      version: config.POS_VERSION,
      buildSha: config.POS_BUILD_SHA,
      adminPort: config.POS_ADMIN_PORT,
      count: tasks.keys().length,
    },
    'process.started',
  );
}

void main();
