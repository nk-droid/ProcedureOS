import Fastify, { LogController } from 'fastify';
import type {
  FastifyError,
  FastifyInstance,
  FastifyReply,
  FastifyRequest,
  RawReplyDefaultExpression,
  RawRequestDefaultExpression,
  RawServerDefault,
} from 'fastify';
import type { Logger } from 'pino';
import { GetSystemStatusRequest } from '@procedureos/contracts';
import type { CorrelationId, HealthStatus, SystemStatus } from '@procedureos/contracts';
import type { Clock } from '../clock.js';
import type { Config } from '../config.js';
import { hashAccountId } from '../logging.js';
import { surfaceFromModuleType } from '../fit/surface.js';
import { FitVerificationError } from '../fit/types.js';
import type { FitDerivedContext, FitVerifier } from '../fit/types.js';
import { CORRELATION_HEADER, resolveCorrelationId } from './correlation.js';
import { err, ok } from './envelope.js';

/**
 * Kernel HTTP server (S01 bootstrap for IF-02; S02 replaces the hand-written query route with the
 * `defineQuery` registry on 11 Dec). Route registration is allowed ONLY under kernel/http
 * (R-DEP-11, S01-DR-021).
 */
export type ServerDeps = {
  config: Pick<
    Config,
    | 'POS_VERSION'
    | 'POS_BUILD_SHA'
    | 'FORGE_ENVIRONMENT_TYPE'
    | 'POS_LOG_HASH_SALT'
    | 'BODY_LIMIT_BYTES'
  >;
  fitVerifier: FitVerifier;
  clock: Clock;
  logger: Logger;
};

declare module 'fastify' {
  interface FastifyRequest {
    correlationId: CorrelationId;
    fit: FitDerivedContext | null;
  }
}

/** Identity-like fields that are never trusted from a request body (S00 §7.1 step 3). */
const BODY_IDENTITY_FIELDS = [
  'tenantId',
  'accountId',
  'principal',
  'installationId',
  'cloudId',
  'roles',
  'permissions',
] as const;

function stripIdentityFields(body: unknown): { body: unknown; stripped: string[] } {
  if (typeof body !== 'object' || body === null || Array.isArray(body)) {
    return { body, stripped: [] };
  }
  const stripped: string[] = [];
  const strip = (obj: Record<string, unknown>, prefix: string): Record<string, unknown> => {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(obj)) {
      if ((BODY_IDENTITY_FIELDS as readonly string[]).includes(k)) stripped.push(prefix + k);
      else out[k] = v;
    }
    return out;
  };
  const top = strip(body as Record<string, unknown>, '');
  const params = top['params'];
  if (typeof params === 'object' && params !== null && !Array.isArray(params)) {
    top['params'] = strip(params as Record<string, unknown>, 'params.');
  }
  return { body: top, stripped };
}

export type KernelServer = FastifyInstance<
  RawServerDefault,
  RawRequestDefaultExpression,
  RawReplyDefaultExpression,
  Logger
>;

export function buildServer(deps: ServerDeps): KernelServer {
  const { config, fitVerifier, clock, logger } = deps;
  const app = Fastify({
    loggerInstance: logger,
    // Request logs are emitted by our own allow-listed `http.request.completed` hook.
    logController: new LogController({ disableRequestLogging: true }),
    bodyLimit: config.BODY_LIMIT_BYTES,
    trustProxy: true,
    // Correlation IDs replace Fastify's numeric request IDs in our logs.
    genReqId: (req) => resolveCorrelationId(req.headers[CORRELATION_HEADER]),
  });

  app.decorateRequest('correlationId', null as unknown as CorrelationId);
  app.decorateRequest('fit', null);

  app.addHook('onRequest', (request, reply, done) => {
    request.correlationId = request.id as CorrelationId;
    // Note: `reply` is thenable — awaiting it in a hook would wait for the response.
    reply.header(CORRELATION_HEADER, request.correlationId);
    done();
  });

  app.addHook('onResponse', (request, reply, done) => {
    request.log.info(
      {
        correlationId: request.correlationId,
        method: request.method,
        route: request.routeOptions.url ?? 'unmatched',
        statusCode: reply.statusCode,
        durationMs: Math.round(reply.elapsedTime),
      },
      'http.request.completed',
    );
    done();
  });

  /** FIT gate: runs before body parsing; failures never reach a handler (S01-AC-018). */
  const requireFit = async (
    request: FastifyRequest,
    reply: FastifyReply,
  ): Promise<FastifyReply | undefined> => {
    try {
      request.fit = await fitVerifier.verify(request.headers.authorization);
    } catch (error) {
      const reason = error instanceof FitVerificationError ? error.reason : 'FIT_MALFORMED';
      const detail = error instanceof FitVerificationError ? error.detail : {};
      request.log.warn(
        {
          correlationId: request.correlationId,
          reason,
          route: request.routeOptions.url,
          ...detail,
        },
        'fit.rejected',
      );
      const failure =
        error instanceof FitVerificationError && error.isDependencyFailure
          ? err('DEPENDENCY_UNAVAILABLE', request.correlationId, { retryAfterSeconds: 5 })
          : err('UNAUTHENTICATED', request.correlationId);
      return reply.code(failure.status).send(failure.body);
    }
    const fit = request.fit;
    request.log.info(
      {
        correlationId: request.correlationId,
        installationId: fit.installationId,
        cloudId: fit.cloudId,
        environment: fit.environment.type,
        environmentId: fit.environment.id,
        principalType: fit.principal.kind,
        accountIdHash:
          fit.principal.kind === 'USER'
            ? hashAccountId(config.POS_LOG_HASH_SALT, fit.principal.accountId)
            : null,
        moduleKey: fit.moduleKey,
        moduleType: fit.moduleType,
        surface: surfaceFromModuleType(fit.moduleType),
      },
      'fit.verified',
    );
    return undefined;
  };

  app.get('/v1/health', async (_request, reply) => {
    const health: HealthStatus = {
      status: 'ok',
      service: 'procedureos-control-plane',
      version: config.POS_VERSION,
      buildSha: config.POS_BUILD_SHA,
    };
    return reply.send(ok(health, _request.correlationId));
  });

  /** Internal readiness (not routed publicly; S22). S02 adds DB/migration checks on 11 Dec. */
  app.get('/v1/ready', async (request, reply) => {
    return reply.send(ok({ status: 'ready' as const }, request.correlationId));
  });

  app.post('/v1/query/getSystemStatus', { onRequest: requireFit }, async (request, reply) => {
    const { body, stripped } = stripIdentityFields(request.body);
    if (stripped.length > 0) {
      request.log.warn(
        { correlationId: request.correlationId, fields: stripped },
        'security.body_identity_ignored',
      );
    }
    const parsed = GetSystemStatusRequest.safeParse(body);
    if (!parsed.success) {
      const failure = err('VALIDATION_FAILED', request.correlationId, {
        fieldErrors: parsed.error.issues.map((i) => ({
          path: i.path.join('.'),
          code: i.code.toUpperCase(),
          message: 'Invalid value.',
        })),
      });
      return reply.code(failure.status).send(failure.body);
    }
    const fit = request.fit;
    if (fit === null) throw new Error('FIT gate did not run');
    const status: SystemStatus = {
      service: 'procedureos-control-plane',
      version: config.POS_VERSION,
      buildSha: config.POS_BUILD_SHA,
      environment: config.FORGE_ENVIRONMENT_TYPE,
      invocation: {
        verified: true,
        surface: surfaceFromModuleType(fit.moduleType),
        principalType: fit.principal.kind,
        installationBound: true,
      },
      serverTime: clock.now(),
    };
    return reply.send(ok(status, request.correlationId));
  });

  app.setNotFoundHandler(async (request, reply) => {
    const failure = err('NOT_FOUND', request.correlationId);
    return reply.code(failure.status).send(failure.body);
  });

  app.setErrorHandler(async (error: FastifyError, request, reply) => {
    if (error.code === 'FST_ERR_CTP_BODY_TOO_LARGE') {
      const failure = err('VALIDATION_FAILED', request.correlationId, {
        fieldErrors: [{ path: '', code: 'PAYLOAD_TOO_LARGE', message: 'Request body too large.' }],
      });
      return reply.code(failure.status).send(failure.body);
    }
    if (error.statusCode !== undefined && error.statusCode >= 400 && error.statusCode < 500) {
      const failure = err('VALIDATION_FAILED', request.correlationId, {
        fieldErrors: [{ path: '', code: 'MALFORMED_REQUEST', message: 'Malformed request.' }],
      });
      return reply.code(failure.status).send(failure.body);
    }
    request.log.error(
      { correlationId: request.correlationId, errorName: error.name, errorCode: error.code },
      'http.unhandled_error',
    );
    const failure = err('INTERNAL_ERROR', request.correlationId);
    return reply.code(failure.status).send(failure.body);
  });

  return app;
}
