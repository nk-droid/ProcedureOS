import Fastify, { LogController } from 'fastify';
import type { Logger } from 'pino';
import { PUBLISHER_HEARTBEAT_MAX_AGE_MS } from '@procedureos/kernel';
import type { Database, JobRunner, OutboxPublisher } from '@procedureos/kernel';
import type { JwksCache } from '../fit/jwks-cache.js';
import type { KernelServer } from './types.js';

/** One readiness check; it fails by throwing or returning `false`. */
export type ReadinessCheck = {
  readonly name: string;
  readonly check: () => Promise<boolean | undefined>;
};

/** What `/metrics` renders; a prom-client `Registry` satisfies it. */
export type MetricsSource = {
  readonly contentType: string;
  metrics(): Promise<string>;
};

export type ReadinessReport = {
  readonly status: 'ready' | 'not_ready';
  readonly checks: Readonly<Record<string, 'ok' | 'fail'>>;
};

export const READINESS_CHECK_TIMEOUT_MS = 500;

async function passes(check: ReadinessCheck, timeoutMs: number): Promise<boolean> {
  let timer: NodeJS.Timeout | undefined;
  const timeout = new Promise<false>((resolve) => {
    timer = setTimeout(() => {
      resolve(false);
    }, timeoutMs);
  });
  try {
    const outcome = await Promise.race([check.check(), timeout]);
    return outcome !== false;
  } catch {
    return false;
  } finally {
    clearTimeout(timer);
  }
}

/** Runs every check concurrently, each bounded by its own timeout (design §8.4). */
export async function readiness(
  checks: readonly ReadinessCheck[],
  timeoutMs = READINESS_CHECK_TIMEOUT_MS,
): Promise<ReadinessReport> {
  const results = await Promise.all(checks.map((c) => passes(c, timeoutMs)));
  const report: Record<string, 'ok' | 'fail'> = {};
  checks.forEach((c, i) => {
    report[c.name] = results[i] === true ? 'ok' : 'fail';
  });
  return {
    status: results.every((r) => r) ? 'ready' : 'not_ready',
    checks: report,
  };
}

type DatabaseReadinessDeps = {
  readonly db: Pick<Database, 'ping' | 'migrationHead'>;
  readonly expectedMigrationHead: string | undefined;
};

/**
 * Both pools answer `SELECT 1` and the newest applied migration is the one this build expects.
 * Without an expected head (local), any applied migration passes.
 */
function databaseChecks(deps: DatabaseReadinessDeps): ReadinessCheck[] {
  return [
    {
      name: 'db_app',
      check: async () => {
        await deps.db.ping('app');
        return true;
      },
    },
    {
      name: 'db_kernel',
      check: async () => {
        await deps.db.ping('kernel');
        return true;
      },
    },
    {
      name: 'migrations',
      check: async () => {
        const head = await deps.db.migrationHead();
        return deps.expectedMigrationHead === undefined
          ? head !== null
          : head === deps.expectedMigrationHead;
      },
    },
  ];
}

/** API-role checks (S02-DR-125): the database checks and a held JWKS key set. */
export function apiReadinessChecks(
  deps: DatabaseReadinessDeps & { readonly jwks: Pick<JwksCache, 'prefetch'> },
): ReadinessCheck[] {
  return [...databaseChecks(deps), { name: 'jwks', check: () => deps.jwks.prefetch() }];
}

/**
 * Worker-role checks (S02-DR-125): the database checks, a running job runner and a running outbox
 * publisher whose last batch committed less than 30 s ago.
 */
export function workerReadinessChecks(
  deps: DatabaseReadinessDeps & {
    readonly runner: Pick<JobRunner, 'state'>;
    readonly publisher: Pick<OutboxPublisher, 'state' | 'heartbeatAgeMs'>;
  },
): ReadinessCheck[] {
  return [
    ...databaseChecks(deps),
    { name: 'job_runner', check: () => Promise.resolve(deps.runner.state === 'running') },
    {
      name: 'publisher',
      check: () => {
        const age = deps.publisher.heartbeatAgeMs();
        return Promise.resolve(
          deps.publisher.state === 'running' &&
            age !== null &&
            age < PUBLISHER_HEARTBEAT_MAX_AGE_MS,
        );
      },
    },
  ];
}

/**
 * Admin server on `POS_ADMIN_PORT` (S02-DR-125): readiness and metrics only, reachable by network
 * policy, never routed by the load balancer. Every other path is 404 with an empty body.
 */
export function buildAdminServer(deps: {
  readonly checks: readonly ReadinessCheck[];
  readonly metrics: MetricsSource;
  readonly logger: Logger;
  readonly checkTimeoutMs?: number;
}): KernelServer {
  const app = Fastify({
    loggerInstance: deps.logger,
    logController: new LogController({ disableRequestLogging: true }),
    // Admin requests log through `deps.logger`: no per-request child with Fastify's request ID.
    childLoggerFactory: (logger) => logger,
    exposeHeadRoutes: false,
  });

  app.get('/v1/ready', async (_request, reply) => {
    const report = await readiness(deps.checks, deps.checkTimeoutMs);
    if (report.status !== 'ready') {
      const failed = Object.entries(report.checks)
        .filter(([, v]) => v === 'fail')
        .map(([k]) => k);
      deps.logger.warn({ checks: failed }, 'readiness.failed');
    }
    return reply
      .code(report.status === 'ready' ? 200 : 503)
      .header('cache-control', 'no-store')
      .send(report);
  });

  app.get('/metrics', async (_request, reply) => {
    const text = await deps.metrics.metrics();
    return reply.header('content-type', deps.metrics.contentType).send(text);
  });

  app.setNotFoundHandler(async (_request, reply) => reply.code(404).send());
  return app;
}
