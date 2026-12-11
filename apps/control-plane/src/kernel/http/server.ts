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
import { stripClientIdentityFields } from '@procedureos/kernel';
import type { Clock } from '../clock.js';
import type { Config } from '../config.js';
import { hashAccountId } from '../logging.js';
import type { BuiltContext, ContextBuilder } from '../fit/context-builder.js';
import { FitVerificationError } from '../fit/types.js';
import type { FitDerivedContext, FitVerifier } from '../fit/types.js';
import { CORRELATION_HEADER, resolveCorrelationId } from './correlation.js';
import { err, ok } from './envelope.js';
import { fieldError, fieldErrorsFromZod } from './field-errors.js';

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
  contextBuilder: ContextBuilder;
  clock: Clock;
  logger: Logger;
};

declare module 'fastify' {
  interface FastifyRequest {
    correlationId: CorrelationId;
    fit: FitDerivedContext | null;
    built: BuiltContext | null;
  }
}

export type KernelServer = FastifyInstance<
  RawServerDefault,
  RawRequestDefaultExpression,
  RawReplyDefaultExpression,
  Logger
>;

export function buildServer(deps: ServerDeps): KernelServer {
  const { config, fitVerifier, contextBuilder, clock, logger } = deps;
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
  app.decorateRequest('built', null);

  app.addHook('onRequest', (request, reply, done) => {
    request.correlationId = request.id as CorrelationId;
    // Note: `reply` is thenable — awaiting it in a hook would wait for the response.
    reply.header(CORRELATION_HEADER, request.correlationId);
    done();
  });

  app.addHook('onResponse', (request, reply, done) => {
    request.built?.tokens.clear();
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

  /**
   * FIT gate and context derivation (S1): runs before body parsing, so failures never reach a
   * handler or the database (S01-AC-018, S02-AC-002).
   */
  const authenticate =
    (tenantBinding: 'REQUIRED' | 'OPTIONAL') =>
    async (request: FastifyRequest, reply: FastifyReply): Promise<FastifyReply | undefined> => {
      try {
        const fit = await fitVerifier.verify(request.headers.authorization);
        request.fit = fit;
        request.built = await contextBuilder.build({
          fit,
          correlationId: request.correlationId,
          headers: request.headers,
          tenantBinding,
        });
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
      const { context, bound } = request.built;
      request.log.info(
        {
          correlationId: request.correlationId,
          installationId: context.installationId,
          cloudId: context.cloudId,
          environment: context.environment,
          environmentId: request.fit.environment.id,
          principalType: context.principal.type,
          accountIdHash:
            'accountId' in context.principal
              ? hashAccountId(config.POS_LOG_HASH_SALT, context.principal.accountId)
              : null,
          moduleKey: request.fit.moduleKey,
          moduleType: request.fit.moduleType,
          surface: context.surface,
          installationBound: bound,
          tokens: context.tokens,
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

  app.post(
    '/v1/query/getSystemStatus',
    { onRequest: authenticate('OPTIONAL') },
    async (request, reply) => {
      const { envelope: body, stripped } = stripClientIdentityFields(request.body, {
        bodyKey: 'params',
      });
      if (stripped.length > 0) {
        request.log.warn(
          { correlationId: request.correlationId, fields: stripped },
          'security.client_identity_field',
        );
      }
      const parsed = GetSystemStatusRequest.safeParse(body);
      if (!parsed.success) {
        const failure = err('VALIDATION_FAILED', request.correlationId, {
          fieldErrors: fieldErrorsFromZod(parsed.error.issues, body),
        });
        return reply.code(failure.status).send(failure.body);
      }
      const built = request.built;
      if (built === null) throw new Error('FIT gate did not run');
      const status: SystemStatus = {
        service: 'procedureos-control-plane',
        version: config.POS_VERSION,
        buildSha: config.POS_BUILD_SHA,
        environment: config.FORGE_ENVIRONMENT_TYPE,
        invocation: {
          verified: true,
          surface: built.context.surface,
          principalType: built.context.principal.type,
          installationBound: built.bound,
        },
        serverTime: clock.now(),
      };
      return reply.send(ok(status, request.correlationId));
    },
  );

  app.setNotFoundHandler(async (request, reply) => {
    const failure = err('NOT_FOUND', request.correlationId);
    return reply.code(failure.status).send(failure.body);
  });

  app.setErrorHandler(async (error: FastifyError, request, reply) => {
    if (error.code === 'FST_ERR_CTP_BODY_TOO_LARGE') {
      const failure = err('VALIDATION_FAILED', request.correlationId, {
        fieldErrors: [fieldError([], 'PAYLOAD_TOO_LARGE')],
      });
      return reply.code(failure.status).send(failure.body);
    }
    if (error.statusCode !== undefined && error.statusCode >= 400 && error.statusCode < 500) {
      const failure = err('VALIDATION_FAILED', request.correlationId, {
        fieldErrors: [fieldError([], 'INVALID_FORMAT')],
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
