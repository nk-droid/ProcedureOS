import {
  AggregateLockRegistry,
  AuditPayloadRegistry,
  CommandRegistry,
  Database,
  DeadLetterStore,
  JobRunner,
  KernelAuditWriter,
  KernelInvariantError,
  OutboxPublisher,
  QueryRegistry,
  SystemClock,
  UlidGenerator,
  loadConfigOrExit,
  meteredCommandHooks,
  startTracing,
} from '@procedureos/kernel';
import { Registry, collectDefaultMetrics } from 'prom-client';
import { COMMAND_EVENTS, commandTelemetry, composeCommands } from './composition/commands.js';
import { composeCompiler } from './composition/compiler.js';
import { composeExtraction } from './composition/extraction.js';
import { composeFlags, flagDefinitions, flagTelemetry } from './composition/flags.js';
import {
  manufacturingCompileCatalog,
  manufacturingDraftingVocabulary,
} from './composition/industry.js';
import { composeProcedurePorts } from './composition/procedure.js';
import { registerProcedureCommands } from './modules/procedure/index.js';
import { composeContext } from './composition/context.js';
import { executionFactsLoader } from './composition/decision-records.js';
import { composeExecution } from './composition/execution.js';
import { RuntimeQueryRepository } from './modules/runtime/index.js';
import { checkRegistrationConformance, composeAuthorization } from './composition/iam.js';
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
  OutboxBacklogProbe,
  outboxTelemetry,
  publisherHeartbeatGauge,
} from './composition/outbox.js';
import { CompositionError } from './composition/ports.js';
import { composeTasks } from './composition/tasks.js';
import { buildAdminServer, workerReadinessChecks } from './kernel/http/admin-server.js';
import { EventLoopMonitor } from './kernel/http/event-loop.js';
import { CONTROL_PLANE_SERVICE, processLogger } from './kernel/logging.js';
import {
  LateMetrics,
  checkMetricLabelNames,
  composeMetrics,
  emptyLabelValues,
} from './kernel/metrics.js';
import { maintenanceTelemetry } from './kernel/tasks/maintenance.js';

/** Exit code for a composition the deployment must not run (EX_CONFIG, as for bad config). */
const EX_CONFIG = 78;

/**
 * `worker` role entry point (D-21; S02-DR-081, S02-DR-091). Runs the Graphile Worker runner over the
 * task registry with the cron items (the kernel's maintenance, including the crash-recovery
 * sweeper; S02-DR-090, S02-DR-093) and the outbox publisher over the subscription registry. Event
 * consumers are delivered by the kernel's `pos.event.deliver` task (S02-DR-083); the runtime
 * registers its tasks and its recovery-sweep cron (T10-017). Work given up on is kept as dead-letter items
 * (T02-035).
 */
async function main(): Promise<void> {
  const config = loadConfigOrExit('worker', process.env);
  // Spans export only with OTEL_EXPORTER_OTLP_ENDPOINT set (S02 design §8.3).
  const tracing = await startTracing({
    serviceName: CONTROL_PLANE_SERVICE,
    role: 'worker',
    version: config.POS_VERSION,
    environment: config.POS_ENV,
    endpoint: config.OTEL_EXPORTER_OTLP_ENDPOINT,
    samplerRatio: config.OTEL_TRACES_SAMPLER_RATIO,
  });
  const metrics = new Registry();
  collectDefaultMetrics({ register: metrics });
  // The S02 catalog binds once the task, cron and consumer registries are sealed (below).
  const late = new LateMetrics();
  const logger = processLogger('worker', config, late);
  const clock = new SystemClock({
    onRegression: (regressionMs) => {
      late.record((m) => {
        m.pos_clock_regressions_total.inc({});
      });
      logger.warn({ regressionMs }, 'clock.regressed');
    },
  });
  const ids = new UlidGenerator();

  const db = new Database(config, {
    onPoolError: (pool, error) => {
      logger.error({ pool, errorName: error.name }, 'db.pool_error');
    },
  });

  const maintenance = maintenanceTelemetry(late, logger);
  const onInvariant = (invariant: string) => {
    late.record((m) => {
      m.pos_kernel_invariant_violations_total.inc({ invariant });
    });
  };
  const usage = usageMeter(clock, logger);
  const telemetry = jobTelemetry(late, logger, onInvariant);
  const deadLetters = new DeadLetterStore({ ids, clock });
  const audit = new KernelAuditWriter({
    clock,
    ids,
    payloads: new AuditPayloadRegistry(),
    strictPayloads: config.POS_ENV === 'local' || config.POS_ENV === 'dev',
    onPlatformEvent: (action) => {
      logger.info({ reason: action }, 'audit.platform_event');
    },
    onPayloadRejected: (action) => {
      late.record((m) => {
        m.pos_audit_payload_rejected_total.inc({ action });
      });
    },
  });
  // The runtime's tasks advance runs into human steps, so the worker composes the same execution
  // ports as `api` (S09 IR source, S11 gateway over S03's cached role mappings, S12, S13, S05).
  // No Jira clients: group refreshes happen in `api`.
  const authorization = composeAuthorization({
    db,
    clock,
    factsLoaders: [executionFactsLoader(new RuntimeQueryRepository())],
  });
  const context = composeContext({ db, clock, ids, audit });
  const catalog = manufacturingCompileCatalog();
  const compiler = composeCompiler({
    db,
    clock,
    ids,
    factSchemas: context.registry,
    catalog,
  });
  const execution = composeExecution({
    db,
    environment: config.environment,
    clock,
    ids,
    authorization,
    compiler: compiler.service,
    context: context.resolver,
    // No person reads explanations through the worker.
    viewer: null,
    catalog,
  });
  // The AI drafter's job (judge-path plan §4 B): the model from this role's configuration (none
  // without OLLAMA_MODEL and OLLAMA_API_KEY: drafts are then skeletons). It saves each draft
  // through the procedure module's commands, dispatched on the worker's own bus (below) as the
  // user who asked for the run.
  const extraction = composeExtraction({
    catalog,
    vocabulary: manufacturingDraftingVocabulary,
    ids,
    config,
    // The worker serves no `startProcedureDrafting`; only `api` re-checks the page viewer.
    viewer: {
      canRead: () =>
        Promise.reject(
          new KernelInvariantError('extraction.viewer', 'the worker serves no drafting command'),
        ),
    },
    log: logger,
  });
  // The tasks, crons and consumers every role composes; the scheduler, runner and publisher
  // share them.
  const { tasks, crons, subscriptions, scheduler } = composeTasks({
    db,
    clock,
    ids,
    audit,
    // The runtime's advance, timer and recovery-sweep tasks (T10-017); same ports as `api`.
    runtime: { environment: config.environment, ports: execution.runtimePorts },
    maintenance: maintenance.maintenance,
    delivery: deliveryTelemetry(late, logger, onInvariant),
    extraTasks: [extraction.task],
  });
  // The commands jobs dispatch in-process: the procedure module's draft commands, which the
  // drafter's job runs joined to its transaction.
  const flags = composeFlags({
    definitions: flagDefinitions(),
    db,
    clock,
    telemetry: flagTelemetry(late, logger),
  });
  const commands = new CommandRegistry();
  const locks = new AggregateLockRegistry();
  registerProcedureCommands(
    commands,
    locks,
    composeProcedurePorts({
      compiler: compiler.service,
      authorization,
      versions: execution.versions,
      diff: compiler.service,
    }),
  );
  commands.seal();
  const commandBus = composeCommands({
    registry: commands,
    tasks,
    locks,
    db,
    flags: flags.reader,
    authz: authorization.authz,
    audit,
    clock,
    ids,
    pseudonymSalt: config.TELEMETRY_PSEUDONYM_SALT,
    hooks: meteredCommandHooks(commandTelemetry(late, logger, onInvariant), usage),
  });
  extraction.bind(commandBus.bus);
  // The S02 metrics catalog over the sealed registries, with every task and consumer's series
  // created up front; then the label guard over every metric of the process (S02-AC-040).
  try {
    checkRegistrationConformance({ commands, queries: new QueryRegistry().seal() });
    late.bind(
      composeMetrics(
        metrics,
        {
          ...emptyLabelValues(),
          task: tasks.keys(),
          consumer: subscriptions.keys(),
          event_type: [...new Set([...COMMAND_EVENTS.values()].map((event) => event.type))],
          cron: crons.keys(),
        },
        { tasks: tasks.keys(), consumers: subscriptions.keys() },
      ),
    );
    checkMetricLabelNames(metrics);
  } catch (error) {
    if (!(error instanceof CompositionError)) throw error;
    process.stderr.write(`pos worker: ${error.message}\n`);
    process.exit(EX_CONFIG);
  }
  const lag = new EventLoopMonitor();
  lag.start();
  late.record((m) => {
    m.pos_event_loop_lag_seconds.onCollect(() => {
      m.pos_event_loop_lag_seconds.set({}, lag.lagMs() / 1000);
    });
  });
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
    deadLetters,
    clock,
    batchSize: config.PUBLISHER_BATCH_SIZE,
    pollIntervalMs: config.PUBLISHER_POLL_MS,
    hooks: meteredOutboxHooks(outboxTelemetry(late, logger, onInvariant), usage),
  });
  publisherHeartbeatGauge(late, publisher);
  const backlog = new OutboxBacklogProbe({
    metrics: late,
    read: () => publisher.backlog(),
    logger,
  });

  // S02-DR-092: readiness fails at once; the runner stops fetching and gives running jobs the
  // grace before aborting them (they are released for a retry) while the publisher finishes its
  // batch; then the pools close. A second signal exits 1 and the sweeper recovers what was held.
  // The deadline must stay below the hosting's stop timeout [VERIFY: SPK-04].
  const shutdown = processShutdown({
    steps: [
      {
        name: 'jobs',
        run: () => stopAll([() => runner.stop(), () => publisher.stop(), () => backlog.stop()]),
      },
      { name: 'policy_listener', run: () => authorization.policyChanges.close() },
      { name: 'flag_listener', run: () => flags.changes.close() },
      {
        name: 'usage',
        run: () => {
          usage.stop();
          lag.stop();
          return Promise.resolve();
        },
      },
      { name: 'admin', run: () => admin.close() },
      { name: 'database', run: () => db.end() },
      // Pending spans get a bounded flush; an unreachable collector only drops them.
      { name: 'tracing', run: () => tracing.shutdown() },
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
  await authorization.policyChanges.start();
  await flags.changes.start();
  await runner.start();
  await publisher.start();
  backlog.start();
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
