import { createLogger } from './kernel/logging.js';

/**
 * `worker` role entry point. The Graphile Worker runner, outbox publisher and sweeper are
 * delivered by S02 (IF-06, after SPK-04). Until then the role starts, reports, and idles so the
 * image and deploy topology (D-21) can be exercised end to end.
 */
const logger = createLogger({ level: process.env['LOG_LEVEL'] ?? 'info' });
logger.info({ role: 'worker' }, 'process.started');
const keepAlive = setInterval(() => undefined, 60_000);
const stop = (signal: string): void => {
  logger.info({ signal }, 'process.shutdown.started');
  clearInterval(keepAlive);
  process.exit(0);
};
process.on('SIGTERM', () => {
  stop('SIGTERM');
});
process.on('SIGINT', () => {
  stop('SIGINT');
});
