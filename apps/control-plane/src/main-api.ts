import {
  AggregateLockRegistry,
  AuditPayloadRegistry,
  CommandRegistry,
  CursorCodec,
  Database,
  KernelAuditReader,
  KernelAuditWriter,
  SystemClock,
  UlidGenerator,
  featureFlagLock,
  loadConfigOrExit,
  setFeatureFlagCommand,
} from '@procedureos/kernel';
import { Counter, Registry, collectDefaultMetrics } from 'prom-client';
import { registerAdministrationCommands } from './composition/administration.js';
import { composeAtlassianTokens, composeJiraClients } from './composition/atlassian.js';
import { commandTelemetry, composeCommands } from './composition/commands.js';
import { registerDeadLetterCommands } from './composition/dead-letters.js';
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
  processShutdown,
  shutdownReadinessCheck,
} from './composition/lifecycle.js';
import { CompositionError } from './composition/ports.js';
import { composeQueries } from './composition/queries.js';
import { composeTasks } from './composition/tasks.js';
import { composeTenantResolver, tenancyTelemetry } from './composition/tenancy.js';
import { ContextBuilder } from './kernel/fit/context-builder.js';
import { JwksCache } from './kernel/fit/jwks-cache.js';
import { S01_SURFACES, SurfaceRegistry } from './kernel/fit/surface-registry.js';
import { claimGatewayTokenReader } from './kernel/fit/token-vault.js';
import { createFitVerifier } from './kernel/fit/verify-fit.js';
import { apiReadinessChecks, buildAdminServer } from './kernel/http/admin-server.js';
import { EventLoopMonitor } from './kernel/http/event-loop.js';
import { DEFAULT_HTTP_LIMITS, buildServer } from './kernel/http/server.js';
import { processLogger, telemetryPseudonyms } from './kernel/logging.js';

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
  const metrics = new Registry();
  collectDefaultMetrics({ register: metrics });
  const logger = processLogger('api', config, metrics);
  const clock = new SystemClock({
    onRegression: (regressionMs) => {
      logger.warn({ regressionMs }, 'clock.regressed');
    },
  });

  const tenancy = tenancyTelemetry(metrics, logger, config.environment);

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
      onResolverEvent: tenancy.onResolverEvent,
    }),
  );
  const jwks = new JwksCache({
    url: new URL(config.FORGE_JWKS_URL),
    clock,
    onEvent: (event) => {
      switch (event.type) {
        case 'jwks.refreshed':
          logger.info({ trigger: event.trigger, count: event.keys }, 'jwks.refreshed');
          break;
        case 'jwks.refresh_failed':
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
  const contextBuilder = new ContextBuilder({
    surfaces: new SurfaceRegistry(S01_SURFACES),
    tenants,
    clock,
    onResolved: tenancy.onResolution,
  });

  const invariantViolations = new Counter({
    name: 'pos_kernel_invariant_violations_total',
    help: 'Kernel invariant violations (code defects), by invariant.',
    labelNames: ['invariant'],
    registers: [metrics],
  });

  // Forwarded Atlassian tokens reach the gateway only through this scope (S15 design §5.4).
  const atlassianTokens = composeAtlassianTokens({ clock, read: claimGatewayTokenReader() });

  // Flags gate features per tenant (S02-DR-110); the cache evicts keys on `NOTIFY pos_flags`.
  const flags = composeFlags({
    definitions: flagDefinitions(),
    db,
    clock,
    telemetry: flagTelemetry(metrics, logger),
  });
  // The audit writer's payload registry; commands that write their own audit rows register here.
  const auditPayloads = new AuditPayloadRegistry();
  const ids = new UlidGenerator();
  const audit = new KernelAuditWriter({
    clock,
    ids,
    payloads: auditPayloads,
    strictPayloads: config.POS_ENV === 'local' || config.POS_ENV === 'dev',
  });
  // Module commands register here before the registry is sealed; the command bus, continuations
  // and the registration conformance check share it. `setFeatureFlag` is the kernel's (T02-021).
  const commands = new CommandRegistry().register(
    setFeatureFlagCommand({ flags: flags.definitions, payloads: auditPayloads }),
  );
  // The aggregates registered commands name in `expected` (S11).
  const locks = new AggregateLockRegistry();
  locks.register(featureFlagLock);
  // The worker's tasks (composeTasks): jobs scheduled by a command run there, and dead-letter
  // items are replayed here (T02-035).
  const { tasks, scheduler } = composeTasks({ db, clock, ids, audit });
  // One gateway core for the process. Calls as the user need the invocation's user token, which
  // Forge forwards only when the remote endpoint enables `appUserToken` [VERIFY: SPK-01].
  const jira = composeJiraClients({ clock, tokens: atlassianTokens.provider });
  const authorization = composeAuthorization({
    db,
    clock,
    // The directory adds accounts and refreshes groups through the gateway (T03-015).
    jira,
    continuations: {
      audit: new KernelAuditReader({ cursors: new CursorCodec(config.CURSOR_HMAC_KEYS, clock) }),
      commands,
    },
    onDecision: authzTelemetry(metrics),
    onCapabilities: capabilitiesTelemetry(metrics),
    onGroupLookup: groupTelemetry(metrics),
    onRoleMappingResolution: roleMappingTelemetry(metrics),
    onPolicyListener: policyListenerTelemetry(metrics, logger),
  });
  // Role assignments (T03-013) and the bootstrap administration claim (T03-016) share the
  // directory `authorize` reads; tenant settings (T03-008) register with them. Continuations read
  // the registry only once it is sealed here. Tenant admins replay and discard dead-letter items
  // with them (T02-035).
  registerDeadLetterCommands(commands, locks, { scheduler });
  registerAdministrationCommands(commands, locks, {
    directory: authorization.directory,
    jira,
    clock,
    payloads: auditPayloads,
  }).seal();
  // Kinds without a facts loader are omitted from capabilities until their modules register one.
  const { loaded, missing } = authorization.factsLoaders;
  logger.info({ loadedKinds: loaded, missingKinds: missing }, 'iam.facts_loaders.report');

  const onInvariant = (invariant: string, security: boolean): void => {
    invariantViolations.inc({ invariant });
    if (security) logger.warn({ invariant }, 'security.invariant_violation');
  };

  const build = { version: config.POS_VERSION, buildSha: config.POS_BUILD_SHA };
  const queries = composeQueries({
    info: { ...build, environment: config.environment },
    db,
    flags: flags.reader,
    flagDefinitions: flags.definitions,
    authz: authorization.authz,
    capabilities: authorization.capabilities,
    roleMappings: authorization.roleMappings,
    ...(authorization.principalSearch === undefined
      ? {}
      : { principalSearch: authorization.principalSearch }),
    audit,
    cursorKeys: config.CURSOR_HMAC_KEYS,
    clock,
    onInvariant,
    onIdentityFieldsIgnored: tenancy.onIdentityFieldsIgnored,
  });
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
    hooks: commandTelemetry(metrics, logger, onInvariant),
    onIdentityFieldsIgnored: tenancy.onIdentityFieldsIgnored,
  });
  // S03-DR-051: refuse to start while any registration breaks the principal policy, and while an
  // operation is gated by a flag S6 cannot evaluate.
  composedOrExit(() => {
    checkRegistrationConformance({ commands, queries: queries.registry });
    checkFlagReferences({ definitions: flags.definitions, commands, queries: queries.registry });
  });

  const lag = new EventLoopMonitor();
  lag.start();
  const app = buildServer({
    build,
    fitVerifier,
    contextBuilder,
    commands: atlassianTokens.scoped(commandBus.dispatcher),
    queries: atlassianTokens.scoped(queries.dispatcher),
    pseudonymize: telemetryPseudonyms(config.TELEMETRY_PSEUDONYM_SALT),
    lag,
    logger,
    limits: { ...DEFAULT_HTTP_LIMITS, commandBodyBytes: config.REQUEST_MAX_BODY_BYTES },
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
      { name: 'admin', run: () => admin.close() },
      { name: 'policy_listener', run: () => authorization.policyChanges.close() },
      { name: 'flag_listener', run: () => flags.changes.close() },
      { name: 'database', run: () => db.end() },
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
