import {
  AggregateLockRegistry,
  AuditPayloadRegistry,
  CommandRegistry,
  CursorCodec,
  Database,
  KernelAuditReader,
  KernelAuditWriter,
  KernelOutboxWriter,
  SystemClock,
  UlidGenerator,
  loadConfigOrExit,
  meteredCommandHooks,
  meteredQueryHooks,
  startTracing,
} from '@procedureos/kernel';
import { Registry, collectDefaultMetrics } from 'prom-client';
import { adminOverviewTelemetry } from './composition/admin-overview.js';
import {
  composeAtlassianTokens,
  composeGatewayCore,
  gatewayLogHooks,
  composeJiraClients,
} from './composition/atlassian.js';
import { registerProcessCommands } from './composition/command-registry.js';
import { composeCompiler } from './composition/compiler.js';
import {
  QUALITY_REGISTER_FIELDS,
  manufacturingCompileCatalog,
  manufacturingDraftingVocabulary,
} from './composition/industry.js';
import { composeExtraction } from './composition/extraction.js';
import { hasSucceededAiRun } from './modules/extraction/index.js';
import { QUALITY_ATTESTED_REGISTERS, composeContext } from './composition/context.js';
import {
  executionAuthzFacts,
  executionFactsLoader,
  snapshotScopes,
} from './composition/decision-records.js';
import {
  ExecutionIssueLinkRepository,
  gatewayIssueVisibility,
} from './modules/integration/index.js';
import { composeExecution } from './composition/execution.js';
import { composeRunParticipation } from './composition/run-participation.js';
import { RuntimeQueryRepository } from './modules/runtime/index.js';
import { gatewayIssueSecurityCheck } from './modules/context/index.js';
import { hmacArtifactSigner } from './composition/artifact-signer.js';
import { composeProcedurePorts } from './composition/procedure.js';
import { composeSampleWorkspace } from './composition/sample.js';
import { composeSource } from './composition/source.js';
import { COMMAND_EVENTS, commandTelemetry, composeCommands } from './composition/commands.js';
import { composeForgeEvents } from './composition/events.js';
import {
  checkFlagReferences,
  composeFlags,
  flagDefinitions,
  flagTelemetry,
} from './composition/flags.js';
import {
  authzTelemetry,
  capabilitiesTelemetry,
  checkRegistrationConformance,
  composeAuthorization,
  groupTelemetry,
  policyListenerTelemetry,
  roleMappingTelemetry,
} from './composition/iam.js';
import {
  API_DRAIN_MS,
  apiShutdownTelemetry,
  SHUTDOWN_MARGIN_MS,
  drain,
  meteredDispatcher,
  processShutdown,
  shutdownReadinessCheck,
  usageMeter,
} from './composition/lifecycle.js';
import { CompositionError } from './composition/ports.js';
import { composeQueries, queryTelemetry } from './composition/queries.js';
import { composeTasks } from './composition/tasks.js';
import { composeTenantResolver, tenancyTelemetry } from './composition/tenancy.js';
import { ContextBuilder } from './kernel/fit/context-builder.js';
import { JwksCache } from './kernel/fit/jwks-cache.js';
import { createAgentGateway } from './modules/agent-gateway/index.js';
import { AGENT_SURFACES, S01_SURFACES, SurfaceRegistry } from './kernel/fit/surface-registry.js';
import { claimGatewayTokenReader } from './kernel/fit/token-vault.js';
import { FIT_FAILURE_REASONS } from './kernel/fit/types.js';
import { createFitVerifier } from './kernel/fit/verify-fit.js';
import { apiReadinessChecks, buildAdminServer } from './kernel/http/admin-server.js';
import { EventLoopMonitor } from './kernel/http/event-loop.js';
import { DEFAULT_HTTP_LIMITS, HTTP_ROUTES, buildServer } from './kernel/http/server.js';
import { CONTROL_PLANE_SERVICE, processLogger, telemetryPseudonyms } from './kernel/logging.js';
import {
  LateMetrics,
  checkMetricLabelNames,
  composeMetrics,
  emptyLabelValues,
  meteredAuthz,
} from './kernel/metrics.js';

/** Exit code for a composition the deployment must not run (EX_CONFIG, as for bad config). */
const EX_CONFIG = 78;

/** Runs one composition step; a {@link CompositionError} exits the process with EX_CONFIG. */
function composedOrExit<T>(step: () => T): T {
  try {
    return step();
  } catch (error) {
    if (error instanceof CompositionError) {
      process.stderr.write(`pos api: ${error.message}\n`);
      process.exit(EX_CONFIG);
    }
    throw error;
  }
}

/** `api` role entry point (D-21: one image, api + worker roles; S02 design §4.7, §8.4). */
async function main(): Promise<void> {
  const config = loadConfigOrExit('api', process.env);
  // Spans export only with OTEL_EXPORTER_OTLP_ENDPOINT set (S02 design §8.3).
  const tracing = await startTracing({
    serviceName: CONTROL_PLANE_SERVICE,
    role: 'api',
    version: config.POS_VERSION,
    environment: config.POS_ENV,
    endpoint: config.OTEL_EXPORTER_OTLP_ENDPOINT,
    samplerRatio: config.OTEL_TRACES_SAMPLER_RATIO,
  });
  const metrics = new Registry();
  collectDefaultMetrics({ register: metrics });
  // The S02 catalog binds once the registries its labels draw from are sealed (below).
  const late = new LateMetrics();
  const logger = processLogger('api', config, late);
  const clock = new SystemClock({
    onRegression: (regressionMs) => {
      late.record((m) => {
        m.pos_clock_regressions_total.inc({});
      });
      logger.warn({ regressionMs }, 'clock.regressed');
    },
  });

  const tenancy = tenancyTelemetry(metrics, logger, config.environment);
  const signal = (
    name: 'CLIENT_IDENTITY_FIELD' | 'INVARIANT_VIOLATION' | 'TENANCY_INSTALLATION_NOT_ACCEPTED',
    count = 1,
  ): void => {
    late.record((m) => {
      m.pos_security_signals_total.inc({ signal: name }, count);
    });
  };
  const onIdentityFieldsIgnored = (fields: readonly string[]): void => {
    tenancy.onIdentityFieldsIgnored(fields);
    signal('CLIENT_IDENTITY_FIELD', fields.length);
  };

  const db = new Database(config, {
    onPoolError: (pool, error) => {
      logger.error({ pool, errorName: error.name }, 'db.pool_error');
    },
  });

  const tenants = composedOrExit(() =>
    composeTenantResolver({
      db,
      clock,
      posEnv: config.POS_ENV,
      appId: config.FORGE_APP_ID,
      environment: config.environment,
      dataRegion: config.POS_DATA_REGION,
      onResolverEvent: (event) => {
        tenancy.onResolverEvent(event);
        if (event.outcome === 'NOT_ACCEPTED') signal('TENANCY_INSTALLATION_NOT_ACCEPTED');
      },
    }),
  );
  const jwks = new JwksCache({
    url: new URL(config.FORGE_JWKS_URL),
    clock,
    onEvent: (event) => {
      switch (event.type) {
        case 'jwks.refreshed':
          late.record((m) => {
            m.pos_jwks_refresh_total.inc({ result: 'ok' });
            m.pos_jwks_keys.set({}, event.keys);
          });
          logger.info({ trigger: event.trigger, count: event.keys }, 'jwks.refreshed');
          break;
        case 'jwks.refresh_failed':
          late.record((m) => {
            m.pos_jwks_refresh_total.inc({ result: 'error' });
          });
          logger.warn({ trigger: event.trigger, reason: event.reason }, 'jwks.refresh_failed');
          break;
        case 'jwks.expired':
          logger.warn('jwks.expired');
      }
    },
  });
  void jwks.prefetch();

  const fitVerifier = createFitVerifier({
    keys: jwks,
    clock,
    issuer: config.FORGE_FIT_ISSUER,
    audience: config.FORGE_APP_AUDIENCE,
    appId: config.FORGE_APP_ID,
    algorithms: config.FIT_ALLOWED_ALGS,
    allowedEnvironmentIds: config.FORGE_ALLOWED_ENVIRONMENT_IDS,
    environmentType: config.environment,
    clockSkewSeconds: config.FIT_CLOCK_SKEW_SECONDS,
    maxLifetimeSeconds: config.FIT_MAX_LIFETIME_SECONDS,
  });
  // Forwarded Atlassian tokens reach the gateway only through this scope (S15 design §5.4).
  const atlassianTokens = composeAtlassianTokens({ clock, read: claimGatewayTokenReader() });

  // Flags gate features per tenant (S02-DR-110); the cache evicts keys on `NOTIFY pos_flags`.
  const flags = composeFlags({
    definitions: flagDefinitions(),
    db,
    clock,
    telemetry: flagTelemetry(late, logger),
  });
  // The audit writer's payload registry; commands that write their own audit rows register here.
  const auditPayloads = new AuditPayloadRegistry();
  const ids = new UlidGenerator();
  const audit = new KernelAuditWriter({
    clock,
    ids,
    payloads: auditPayloads,
    strictPayloads: config.POS_ENV === 'local' || config.POS_ENV === 'dev',
    onPayloadRejected: (action) => {
      late.record((m) => {
        m.pos_audit_payload_rejected_total.inc({ action });
      });
    },
  });
  // Commands register with registerProcessCommands before the registry is sealed; the command
  // bus, continuations and the registration conformance check share it.
  const commands = new CommandRegistry();
  // The aggregates registered commands name in `expected` (S11).
  const locks = new AggregateLockRegistry();
  // One gateway core for the process. Calls as the user need the invocation's user token, which
  // Forge forwards only when the remote endpoint enables `appUserToken` [VERIFY: SPK-01].
  const gatewayCore = composeGatewayCore({
    clock,
    tokens: atlassianTokens.provider,
    hooks: gatewayLogHooks(logger),
  });
  // The sample workspace (judge path A1-A3): sample contexts get fixture Jira and Confluence
  // ports, never the gateway; its loader fills a sample tenant through the command bus.
  const sample = composeSampleWorkspace({
    db,
    clock,
    ids,
    audit,
    outbox: new KernelOutboxWriter({ ids, events: COMMAND_EVENTS }),
    jira: composeJiraClients({ clock, tokens: atlassianTokens.provider, core: gatewayCore }),
    registerFields: QUALITY_REGISTER_FIELDS,
    within: atlassianTokens.runWithin,
    policies: () => authorization.policies,
    telemetry: {
      onLoaded: ({ durationMs }) => {
        logger.info({ durationMs }, 'sample.loaded');
      },
      onLoadFailed: ({ step, code, reason }) => {
        logger.warn({ step, code, reason }, 'sample.load_failed');
      },
    },
  });
  const jira = sample.jira;
  // Confluence source import and reads (S04, T04-008/009) over the same gateway core.
  const source = composeSource({ core: gatewayCore, metrics: late, confluence: sample.confluence });
  const contextBuilder = new ContextBuilder({
    surfaces: new SurfaceRegistry([...S01_SURFACES, ...AGENT_SURFACES]),
    tenants,
    clock,
    onResolved: tenancy.onResolution,
    sample: sample.routing,
  });
  const auditReader = new KernelAuditReader({
    cursors: new CursorCodec(config.CURSOR_HMAC_KEYS, clock),
  });
  // S10's run facts, so PARTICIPATING `execution.*` grants are judged (IF-28): the run's
  // assignees and evidence reviewers through S03's role mappings, read once S03 is composed.
  const participation = composeRunParticipation({
    environment: config.environment,
    clock,
    ids,
    roleMappings: {
      resolveRoleMapping: (...args) => authorization.roleMappings.resolveRoleMapping(...args),
    },
  });
  const authorization = composeAuthorization({
    db,
    clock,
    // The directory adds accounts and refreshes groups through the gateway (T03-015).
    jira,
    factsLoaders: [executionFactsLoader(new RuntimeQueryRepository({ participation }))],
    continuations: { audit: auditReader, commands },
    onDecision: authzTelemetry(metrics),
    onCapabilities: capabilitiesTelemetry(metrics),
    onGroupLookup: groupTelemetry(metrics),
    onRoleMappingResolution: roleMappingTelemetry(metrics),
    onPolicyListener: policyListenerTelemetry(metrics, logger),
  });
  // Import -> compile -> publish path (S05, S06, S09): the context registry feeds the compiler its
  // fact schemas, and the procedure module takes the compiler, a snapshot ledger (IF-13), IAM (IF-09)
  // and a no-holds query. Releases are signed when `ARTIFACT_HMAC_KEY` is set.
  const context = composeContext({
    db,
    clock,
    ids,
    audit,
    jira: { clients: jira, context: atlassianTokens.currentContext },
  });
  const catalog = manufacturingCompileCatalog();
  const compiler = composeCompiler({
    db,
    clock,
    ids,
    factSchemas: context.registry,
    catalog,
  });
  // Execution path (SEQ-04–SEQ-08): S09's version reader is S10's IR source; S11's gateway, S12's
  // evidence gate and S13's qualification gateway are S10's ports; S05 resolves its checkpoints.
  const execution = composeExecution({
    db,
    environment: config.environment,
    clock,
    ids,
    authorization,
    compiler: compiler.service,
    context: context.resolver,
    contextContracts: context.registry,
    logger,
    viewer: context.viewer,
    catalog,
  });
  logger.info(
    { boundPorts: execution.work.ports.bound, missingPorts: execution.work.ports.missing },
    'work.ports.report',
  );
  const procedure = composeProcedurePorts({
    compiler: compiler.service,
    authorization,
    versions: execution.versions,
    diff: compiler.service,
    ...(config.ARTIFACT_HMAC_KEY === undefined
      ? {}
      : { signer: hmacArtifactSigner(config.ARTIFACT_HMAC_KEY) }),
  });
  // The AI drafter (judge-path plan §4 B): `api` queues drafting runs and serves their reads;
  // the worker drafts them, so no model is configured here.
  const extraction = composeExtraction({
    catalog,
    vocabulary: manufacturingDraftingVocabulary,
    ids,
    config: null,
    viewer: source.queries.viewer,
  });
  // The worker's tasks (composeTasks): jobs scheduled by a command run there, and dead-letter
  // items are replayed here (T02-035). The runtime (S10) composes over that scheduler with the
  // execution ports; S11, S12 and S13 then bind to its control service and read models.
  const { tasks, crons, subscriptions, scheduler, runtime } = composeTasks({
    db,
    clock,
    ids,
    audit,
    runtime: { environment: config.environment, ports: execution.runtimePorts },
    extraTasks: [extraction.task],
  });
  const bound = runtime === null ? null : execution.bind(runtime, { reader: auditReader });
  // Forge trigger events (T02-038): S15 and S03 register their kinds in composeForgeEvents.
  const events = composedOrExit(() => composeForgeEvents({ db, scheduler, ids, tasks }));
  // S15 issue links (T15-020): the origin link is recorded by `linkExecutionToIssue` after the
  // start, with the browse proof; the run's facts come from S10.
  const integration =
    runtime === null
      ? undefined
      : {
          links: new ExecutionIssueLinkRepository(clock),
          runs: executionAuthzFacts(runtime.reads),
          authz: authorization.authz,
          issues: gatewayIssueVisibility(jira),
        };
  // `setFeatureFlag` (T02-021), the dead-letter commands (T02-035), and the role-assignment,
  // bootstrap-claim and tenant-settings commands (T03-008, T03-013, T03-016), which share the
  // directory `authorize` reads. Continuations read the registry only once it is sealed here.
  registerProcessCommands(commands, locks, {
    flags: flags.definitions,
    scheduler,
    directory: authorization.directory,
    jira,
    clock,
    payloads: auditPayloads,
    source: source.commands,
    ...(runtime === null ? {} : { runtime }),
    procedure,
    compiler: compiler.module,
    ...(bound === null
      ? {}
      : {
          work: bound.work,
          evidence: bound.evidence,
          ...(bound.qualification === undefined ? {} : { qualification: bound.qualification }),
        }),
    ...(integration === undefined ? {} : { integration }),
    // An admin's issue-security attestation of the quality registers (T05-016 thin).
    contextCommands: {
      attestations: {
        registers: QUALITY_ATTESTED_REGISTERS,
        issueSecurity: gatewayIssueSecurityCheck({ jira, clock }),
      },
    },
    extraction: extraction.commands,
    sampleWorkspace: true,
  });
  // Kinds without a facts loader are omitted from capabilities until their modules register one.
  const { loaded, missing } = authorization.factsLoaders;
  logger.info({ loadedKinds: loaded, missingKinds: missing }, 'iam.facts_loaders.report');

  const onInvariant = (invariant: string, security: boolean): void => {
    late.record((m) => {
      m.pos_kernel_invariant_violations_total.inc({ invariant });
    });
    if (!security) return;
    signal('INVARIANT_VIOLATION');
    logger.warn({ invariant }, 'security.invariant_violation');
  };
  // S9 calls, counted by result (S02 design §8.2); commands and queries share the binding.
  const authz = meteredAuthz(authorization.authz, late);
  // Per-tenant commands, queries, audit rows and request bytes, logged as `tenant.usage` every
  // 60 s (S02-DR-126).
  const usage = usageMeter(clock, logger);

  const build = { version: config.POS_VERSION, buildSha: config.POS_BUILD_SHA };
  const queries = composeQueries({
    info: { ...build, environment: config.environment },
    db,
    flags: flags.reader,
    flagDefinitions: flags.definitions,
    authz,
    capabilities: authorization.capabilities,
    roleMappings: authorization.roleMappings,
    ...(authorization.principalSearch === undefined
      ? {}
      : { principalSearch: authorization.principalSearch }),
    audit,
    cursorKeys: config.CURSOR_HMAC_KEYS,
    clock,
    onInvariant,
    onIdentityFieldsIgnored,
    hooks: meteredQueryHooks(queryTelemetry(late, logger), usage),
    adminOverview: { onProviderFailed: adminOverviewTelemetry(logger) },
    source: source.queries,
    ...(runtime === null
      ? {}
      : {
          runtime: {
            state: runtime.repo,
            reads: runtime.reads,
            ...(runtime.irs === null ? {} : { irs: runtime.irs }),
            scopes: snapshotScopes(),
            ...(bound?.deciderIndependent === undefined
              ? {}
              : { deciderIndependent: bound.deciderIndependent }),
          },
        }),
    ...(bound === null ? {} : { evidence: bound.evidence, auditQueries: bound.auditQueries }),
    ...(bound?.context === undefined ? {} : { context: bound.context }),
    attestedRegisters: QUALITY_ATTESTED_REGISTERS,
    ...(bound?.workQueries === undefined ? {} : { work: bound.workQueries }),
    ...(integration === undefined ? {} : { integration }),
    procedure,
    extraction: true,
    // Tour step 6: the sample tenant has a procedure the model drafted.
    sampleWorkspace: { aiDrafted: (tx, ctx) => hasSucceededAiRun(tx, ctx.tenantId) },
  });
  const commandBus = composeCommands({
    registry: commands,
    tasks,
    locks,
    db,
    flags: flags.reader,
    authz,
    audit,
    clock,
    ids,
    pseudonymSalt: config.TELEMETRY_PSEUDONYM_SALT,
    hooks: meteredCommandHooks(commandTelemetry(late, logger, onInvariant), usage),
    onIdentityFieldsIgnored,
  });
  extraction.bind(commandBus.bus);
  sample.bindBus(commandBus.bus);
  // S03-DR-051: refuse to start while any registration breaks the principal policy, and while an
  // operation is gated by a flag S6 cannot evaluate.
  composedOrExit(() => {
    checkRegistrationConformance({ commands, queries: queries.registry });
    checkFlagReferences({ definitions: flags.definitions, commands, queries: queries.registry });
  });
  // The S02 metrics catalog over the sealed registries, with every command and query's series
  // created up front; then the label guard over every metric of the process (S02-AC-040).
  composedOrExit(() => {
    late.bind(
      composeMetrics(
        metrics,
        {
          ...emptyLabelValues(),
          command: commands.names(),
          query: queries.registry.names(),
          task: tasks.keys(),
          consumer: subscriptions.keys(),
          event_type: [...new Set([...COMMAND_EVENTS.values()].map((event) => event.type))],
          cron: crons.keys(),
          flag: flags.definitions.list().map((flag) => flag.key),
          route: HTTP_ROUTES,
          fit_reason: FIT_FAILURE_REASONS,
          inbound_kind: events.registry.kinds(),
        },
        { commands: commands.names(), queries: queries.registry.names() },
      ),
    );
    checkMetricLabelNames(metrics);
  });

  const lag = new EventLoopMonitor();
  lag.start();
  late.record((m) => {
    m.pos_event_loop_lag_seconds.onCollect(() => {
      m.pos_event_loop_lag_seconds.set({}, lag.lagMs() / 1000);
    });
  });
  const app = buildServer({
    build,
    fitVerifier,
    contextBuilder,
    commands: atlassianTokens.scoped(
      meteredDispatcher(sample.commands(commandBus.dispatcher), usage),
    ),
    queries: atlassianTokens.scoped(meteredDispatcher(sample.queries(queries.dispatcher), usage)),
    events,
    agent: createAgentGateway(),
    pseudonymize: telemetryPseudonyms(config.TELEMETRY_PSEUDONYM_SALT),
    lag,
    logger,
    limits: { ...DEFAULT_HTTP_LIMITS, commandBodyBytes: config.REQUEST_MAX_BODY_BYTES },
    metrics: late,
  });

  // S02-DR-092: readiness fails at once; Fastify stops accepting and drains in-flight requests for
  // up to 10 s, then closes their connections; then the policy and flag listeners and the pools
  // close. A second signal exits 1.
  const shutdown = processShutdown({
    steps: [
      {
        name: 'http',
        run: () => {
          lag.stop();
          atlassianTokens.leases.clear();
          return drain(app, API_DRAIN_MS);
        },
      },
      {
        name: 'usage',
        run: () => {
          usage.stop();
          return Promise.resolve();
        },
      },
      { name: 'admin', run: () => admin.close() },
      { name: 'policy_listener', run: () => authorization.policyChanges.close() },
      { name: 'flag_listener', run: () => flags.changes.close() },
      { name: 'database', run: () => db.end() },
      // Pending spans get a bounded flush; an unreachable collector only drops them.
      { name: 'tracing', run: () => tracing.shutdown() },
    ],
    deadlineMs: API_DRAIN_MS + SHUTDOWN_MARGIN_MS,
    onEvent: apiShutdownTelemetry(logger),
  });

  const admin = buildAdminServer({
    checks: [
      ...apiReadinessChecks({
        db,
        jwks,
        expectedMigrationHead: config.POS_EXPECTED_MIGRATION_HEAD,
      }),
      shutdownReadinessCheck(shutdown),
    ],
    metrics,
    logger,
  });

  // Cached policies are evicted on `pos_policy_changed` from here on; should the first attempt
  // fail, it retries in the background and the 5 s TTL bounds staleness meanwhile (T03-023).
  await authorization.policyChanges.start();
  // Changed flags are evicted on `pos_flags` likewise; the 30 s TTL bounds staleness meanwhile.
  await flags.changes.start();
  usage.start();
  await admin.listen({
    host: '0.0.0.0',
    port: config.POS_ADMIN_PORT,
    listenTextResolver: () => 'http.listening',
  });
  await app.listen({
    host: '0.0.0.0',
    port: config.POS_PORT,
    listenTextResolver: () => 'http.listening',
  });
  logger.info(
    {
      environmentType: config.environment,
      buildSha: config.POS_BUILD_SHA,
      port: config.POS_PORT,
      adminPort: config.POS_ADMIN_PORT,
    },
    'process.started',
  );
}

void main();
