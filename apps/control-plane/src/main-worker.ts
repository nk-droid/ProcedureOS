import {
  AuditPayloadRegistry,
  ConsumerRegistry,
  Database,
  DeadLetterStore,
  JobRunner,
  KernelAuditWriter,
  KernelJobScheduler,
  OutboxPublisher,
  SubscriptionRegistry,
  SystemClock,
  TaskRegistry,
  UlidGenerator,
  deliveryTask,
  loadConfigOrExit,
} from '@procedureos/kernel';
import { Counter, Registry, collectDefaultMetrics } from 'prom-client';
import { COMMAND_EVENTS } from './composition/commands.js';
import { deliveryTelemetry } from './composition/delivery.js';
import { jobTelemetry } from './composition/jobs.js';
import {
  SHUTDOWN_MARGIN_MS,
  meteredJobHooks,
  meteredOutboxHooks,
  processShutdown,
  shutdownReadinessCheck,
  workerShutdownTelemetry,
  stopAll,
  usageMeter,
} from './composition/lifecycle.js';
import {
  OUTBOX_ROW_DEAD_LETTERS,
  outboxTelemetry,
  publisherHeartbeatGauge,
} from './composition/outbox.js';
import { buildAdminServer, workerReadinessChecks } from './kernel/http/admin-server.js';
import { processLogger } from './kernel/logging.js';
import { composeMaintenance, maintenanceTelemetry } from './kernel/tasks/maintenance.js';

/**
 * `worker` role entry point (D-21; S02-DR-081, S02-DR-091). Runs the Graphile Worker runner over the
 * task registry with the cron items (the kernel's maintenance, including the crash-recovery
 * sweeper; S02-DR-090, S02-DR-093) and the outbox publisher over the subscription registry. Event
 * consumers are delivered by the kernel's `pos.event.deliver` task (S02-DR-083); no module
 * registers a task, cron or consumer yet. Work given up on is kept as dead-letter items
 * (T02-035).
 */
async function main(): Promise<void> {
  const config = loadConfigOrExit('worker', process.env);
  const metrics = new Registry();
  collectDefaultMetrics({ register: metrics });
  const logger = processLogger('worker', config, metrics);
  const clock = new SystemClock({
    onRegression: (regressionMs) => {
      logger.warn({ regressionMs }, 'clock.regressed');
    },
  });
  const ids = new UlidGenerator();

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

  // Module tasks, crons and consumers register here before the registries are sealed; the
  // scheduler, runner and publisher share them. The task registry is sealed once the delivery
  // task joins it, below.
  const maintenance = maintenanceTelemetry(metrics, logger);
  const tasks = new TaskRegistry();
  const crons = composeMaintenance({ tasks, db, clock, hooks: maintenance.maintenance });
  crons.seal();
  const consumers = new ConsumerRegistry().seal();
  const subscriptions = new SubscriptionRegistry();
  for (const subscription of consumers.subscriptions()) subscriptions.register(subscription);
  subscriptions.seal();
  const onInvariant = (invariant: string) => {
    invariantViolations.inc({ invariant });
  };
  const usage = usageMeter(clock, logger);
  const telemetry = jobTelemetry(metrics, logger, onInvariant);
  const scheduler = new KernelJobScheduler({ tasks, ids });
  const deadLetters = new DeadLetterStore({ ids, clock });
  const audit = new KernelAuditWriter({
    clock,
    ids,
    payloads: new AuditPayloadRegistry(),
    strictPayloads: config.POS_ENV === 'local' || config.POS_ENV === 'dev',
    onPlatformEvent: (action) => {
      logger.info({ reason: action }, 'audit.platform_event');
    },
  });
  // No command bus yet: a consumer that dispatches fails as a code defect until one is composed.
  tasks
    .register(
      deliveryTask({
        db,
        consumers,
        events: COMMAND_EVENTS,
        audit,
        scheduler,
        ids,
        hooks: deliveryTelemetry(metrics, logger, onInvariant),
      }),
    )
    .seal();
  const runner = new JobRunner({
    db,
    scheduler,
    audit,
    deadLetters,
    clock,
    environment: config.environment,
    hooks: meteredJobHooks(telemetry, usage),
    pools: config,
    tasks,
    crons,
    ids,
    cronHooks: maintenance.cron,
    concurrency: config.WORKER_CONCURRENCY,
    shutdownAbortTimeoutMs: config.WORKER_SHUTDOWN_GRACE_MS,
    onRunnerLog: telemetry.onRunnerLog,
    onPoolError: (error) => {
      logger.error({ pool: 'worker', errorName: error.name }, 'db.pool_error');
    },
  });

  const publisher = new OutboxPublisher({
    db,
    scheduler,
    subscriptions,
    audit,
    deadLetters: OUTBOX_ROW_DEAD_LETTERS,
    clock,
    batchSize: config.PUBLISHER_BATCH_SIZE,
    pollIntervalMs: config.PUBLISHER_POLL_MS,
    hooks: meteredOutboxHooks(outboxTelemetry(metrics, logger, onInvariant), usage),
  });
  publisherHeartbeatGauge(metrics, publisher);

  // S02-DR-092: readiness fails at once; the runner stops fetching and gives running jobs the
  // grace before aborting them (they are released for a retry) while the publisher finishes its
  // batch; then the pools close. A second signal exits 1 and the sweeper recovers what was held.
  // The deadline must stay below the hosting's stop timeout [VERIFY: SPK-04].
  const shutdown = processShutdown({
    steps: [
      { name: 'jobs', run: () => stopAll([() => runner.stop(), () => publisher.stop()]) },
      {
        name: 'usage',
        run: () => {
          usage.stop();
          return Promise.resolve();
        },
      },
      { name: 'admin', run: () => admin.close() },
      { name: 'database', run: () => db.end() },
    ],
    deadlineMs: config.WORKER_SHUTDOWN_GRACE_MS + SHUTDOWN_MARGIN_MS,
    onEvent: workerShutdownTelemetry(logger),
  });

  const admin = buildAdminServer({
    checks: [
      ...workerReadinessChecks({
        db,
        runner,
        publisher,
        expectedMigrationHead: config.POS_EXPECTED_MIGRATION_HEAD,
      }),
      shutdownReadinessCheck(shutdown),
    ],
    metrics,
    logger,
  });

  await admin.listen({
    host: '0.0.0.0',
    port: config.POS_ADMIN_PORT,
    listenTextResolver: () => 'http.listening',
  });
  await runner.start();
  await publisher.start();
  usage.start();
  logger.info(
    {
      environmentType: config.environment,
      buildSha: config.POS_BUILD_SHA,
      adminPort: config.POS_ADMIN_PORT,
      count: tasks.keys().length,
    },
    'process.started',
  );
}

void main();
