import { systemClock } from './kernel/clock.js';
import { ConfigError, loadConfig } from './kernel/config.js';
import { createFitVerifier } from './kernel/fit/verify-fit.js';
import { buildServer } from './kernel/http/server.js';
import { createLogger } from './kernel/logging.js';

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
  const fitVerifier = createFitVerifier({
    jwks: new URL(config.FORGE_JWKS_URL),
    jwksTimeoutMs: config.JWKS_TIMEOUT_MS,
    issuer: config.FIT_ISSUER,
    appId: config.FORGE_APP_ID,
    algorithms: config.FIT_ALGORITHMS,
    allowedEnvironmentIds: config.FORGE_ALLOWED_ENVIRONMENT_IDS,
    clockToleranceSeconds: config.FIT_CLOCK_TOLERANCE_SECONDS,
    maxLifetimeSeconds: config.FIT_MAX_LIFETIME_SECONDS,
  });
  const app = buildServer({ config, fitVerifier, clock: systemClock, logger });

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
