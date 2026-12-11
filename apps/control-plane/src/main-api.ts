import { systemClock } from './kernel/clock.js';
import { ConfigError, loadConfig } from './kernel/config.js';
import { CompositionError, interimTenantResolver } from './composition/ports.js';
import { ContextBuilder } from './kernel/fit/context-builder.js';
import { JwksCache } from './kernel/fit/jwks-cache.js';
import { S01_SURFACES, SurfaceRegistry } from './kernel/fit/surface-registry.js';
import { createFitVerifier } from './kernel/fit/verify-fit.js';
import { NO_ROUTES } from './kernel/http/dispatch.js';
import { EventLoopMonitor } from './kernel/http/event-loop.js';
import { DEFAULT_HTTP_LIMITS, buildServer } from './kernel/http/server.js';
import { createLogger, hashAccountId } from './kernel/logging.js';
import { interimQueries } from './kernel/queries/get-system-status.js';

/** `api` role entry point (D-21: one image, api + worker roles). */
async function main(): Promise<void> {
  let config;
  try {
    config = loadConfig(process.env);
  } catch (error) {
    if (error instanceof ConfigError) {
      process.stderr.write(`${error.message}\n`);
      process.exit(2);
    }
    throw error;
  }
  const logger = createLogger({ level: config.LOG_LEVEL });
  const jwks = new JwksCache({
    url: new URL(config.FORGE_JWKS_URL),
    clock: systemClock,
    timeoutMs: config.JWKS_TIMEOUT_MS,
    onEvent: (event) => {
      switch (event.type) {
        case 'jwks.refreshed':
          logger.info({ ...event }, 'jwks.refreshed');
          break;
        case 'jwks.refresh_failed':
          logger.warn({ ...event }, 'jwks.refresh_failed');
          break;
        case 'jwks.expired':
          logger.warn({ ...event }, 'jwks.expired');
      }
    },
  });
  const fitVerifier = createFitVerifier({
    keys: jwks,
    clock: systemClock,
    issuer: config.FIT_ISSUER,
    appId: config.FORGE_APP_ID,
    algorithms: config.FIT_ALGORITHMS,
    allowedEnvironmentIds: config.FORGE_ALLOWED_ENVIRONMENT_IDS,
    environmentType: config.FORGE_ENVIRONMENT_TYPE,
    clockSkewSeconds: config.FIT_CLOCK_TOLERANCE_SECONDS,
    maxLifetimeSeconds: config.FIT_MAX_LIFETIME_SECONDS,
  });
  let tenants;
  try {
    tenants = interimTenantResolver(config.POS_ENV);
  } catch (error) {
    if (error instanceof CompositionError) {
      process.stderr.write(`${error.message}\n`);
      process.exit(2);
    }
    throw error;
  }
  const contextBuilder = new ContextBuilder({
    surfaces: new SurfaceRegistry(S01_SURFACES),
    tenants,
    clock: systemClock,
  });
  const lag = new EventLoopMonitor();
  lag.start();
  const build = { version: config.POS_VERSION, buildSha: config.POS_BUILD_SHA };
  const app = buildServer({
    build,
    fitVerifier,
    contextBuilder,
    commands: NO_ROUTES,
    queries: interimQueries({ ...build, environment: config.FORGE_ENVIRONMENT_TYPE }, systemClock),
    pseudonymize: (accountId) => hashAccountId(config.POS_LOG_HASH_SALT, accountId),
    lag,
    logger,
    limits: { ...DEFAULT_HTTP_LIMITS, commandBodyBytes: config.BODY_LIMIT_BYTES },
  });

  let shuttingDown = false;
  const shutdown = (signal: string): void => {
    if (shuttingDown) process.exit(1);
    shuttingDown = true;
    logger.info({ signal }, 'process.shutdown.started');
    app.close().then(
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

  await app.listen({ host: config.HOST, port: config.PORT });
  logger.info(
    {
      env: config.POS_ENV,
      forgeEnvironment: config.FORGE_ENVIRONMENT_TYPE,
      version: config.POS_VERSION,
      buildSha: config.POS_BUILD_SHA,
      port: config.PORT,
    },
    'process.started',
  );
}

void main();
