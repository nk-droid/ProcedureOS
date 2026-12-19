import Fastify, { LogController } from 'fastify';
import type { FastifyReply, FastifyRequest } from 'fastify';
import type { Logger } from 'pino';
import type { CorrelationId } from '@procedureos/contracts';
import { ForgeEventRegistry, TaskRegistry } from '@procedureos/kernel';
import type { TelemetryPseudonyms } from '@procedureos/kernel';
import type { ContextBuilder, TenantBindingMode } from '../fit/context-builder.js';
import { TokenVault, takeForwardedTokens } from '../fit/token-vault.js';
import type { FitVerifier } from '../fit/types.js';
import { FitVerificationError } from '../fit/types.js';
import {
  PERSONA_HEADER,
  SampleRoutingError,
  WORKSPACE_HEADER,
  sampleRoutingResponse,
} from '../fit/sample-routing.js';
import type { MetricRecorder } from '../metrics.js';
import { installBodyGuard } from './body-guard.js';
import { CORRELATION_HEADER, resolveCorrelationId } from './correlation.js';
import type { RouteDispatcher } from './dispatch.js';
import { DEPENDENCY_RETRY_AFTER_SECONDS, errorResponse, mapError } from './error-mapper.js';
import type { LagProbe } from './event-loop.js';
import { installResponseHeaders } from './headers.js';
import { ROUTE_PARAM, registerBusRoute, routeName } from './routes/bus-route.js';
import { FORGE_EVENTS_ROUTE, registerForgeEventsRoute } from './routes/events-forge.js';
import type { ForgeEventsDeps } from './routes/events-forge.js';
import { AGENT_ROUTE, registerAgentRoute } from './routes/agent-route.js';
import type { AgentGatewayService } from './routes/agent-route.js';
import { registerHealthRoute } from './routes/health.js';
import type { KernelServer } from './types.js';

export type { KernelServer } from './types.js';

/** Request limits and deadlines (S02-DR-029, S02-DR-141). */
export type HttpLimits = {
  /** Default command body limit (`REQUEST_MAX_BODY_BYTES`, 256 KiB). */
  readonly commandBodyBytes: number;
  /** Query body limit (64 KiB). */
  readonly queryBodyBytes: number;
  /** End-to-end deadlines: commands 10 s, queries 8 s. */
  readonly commandDeadlineMs: number;
  readonly queryDeadlineMs: number;
  /** Forge event body limit (64 KiB, S02-DR-095) and deadline (10 s: lifecycle may provision). */
  readonly eventBodyBytes: number;
  readonly eventDeadlineMs: number;
};

/** Names of the forwarded Atlassian tokens a request carried, for `fit.verified`. */
const TOKEN_KINDS = ['user', 'app'] as const;

export const DEFAULT_HTTP_LIMITS: HttpLimits = Object.freeze({
  commandBodyBytes: 256 * 1024,
  queryBodyBytes: 64 * 1024,
  commandDeadlineMs: 10_000,
  queryDeadlineMs: 8_000,
  eventBodyBytes: 64 * 1024,
  eventDeadlineMs: 10_000,
});

export type ServerDeps = {
  readonly build: { readonly version: string; readonly buildSha: string };
  readonly fitVerifier: FitVerifier;
  readonly contextBuilder: ContextBuilder;
  readonly commands: RouteDispatcher;
  readonly queries: RouteDispatcher;
  /** Forge event kinds and their ingress (T02-038); without them every kind is `NOT_FOUND`. */
  readonly events?: ForgeEventsDeps;
  /** The Rovo/MCP tools (platform depth #5); without them every tool is `NOT_FOUND`. */
  readonly agent?: AgentGatewayService;
  /** Keyed pseudonyms for logs: principals, installations and clouds are never logged raw. */
  readonly pseudonymize: TelemetryPseudonyms;
  readonly lag: LagProbe;
  readonly logger: Logger;
  readonly limits?: HttpLimits;
  /** `pos_http_*` and `pos_fit_verifications_total` (S02 design §8.2). */
  readonly metrics?: MetricRecorder;
};

/** A request no route matched, as the `route` label and log field. */
export const UNMATCHED_ROUTE = 'unmatched';

/** The route patterns of the public port: the `route` label's registry. */
export const HTTP_ROUTES: readonly string[] = Object.freeze([
  '/v1/health',
  `/v1/query/:${ROUTE_PARAM.query}`,
  `/v1/cmd/:${ROUTE_PARAM.cmd}`,
  FORGE_EVENTS_ROUTE,
  AGENT_ROUTE,
  UNMATCHED_ROUTE,
]);

const statusClass = (status: number): string => `${String(Math.trunc(status / 100))}xx`;

/** Every kind unregistered: the events route authenticates, then answers `NOT_FOUND`. */
const NO_EVENTS: ForgeEventsDeps = {
  registry: new ForgeEventRegistry().seal(new TaskRegistry().seal()),
  ingress: {
    receive: () => Promise.reject(new Error('no Forge event kinds are registered')),
    receiveLifecycle: () => Promise.reject(new Error('no Forge event kinds are registered')),
  },
};

/**
 * The public HTTP surface (S02 design §4.1): commands, queries, Forge events and health on
 * `POS_PORT`. Route
 * registration is allowed only under `kernel/http` (R-DEP-11, S01-DR-021). Any other path or
 * method, `HEAD` included, gets the `NOT_FOUND` envelope.
 */
export function buildServer(deps: ServerDeps): KernelServer {
  const { fitVerifier, contextBuilder, logger } = deps;
  const limits = deps.limits ?? DEFAULT_HTTP_LIMITS;
  const app = Fastify({
    loggerInstance: logger,
    // Request logs are emitted by our own allow-listed `http.request` hook; request loggers carry
    // the correlation ID.
    logController: new LogController({
      disableRequestLogging: true,
      requestIdLogLabel: 'correlationId',
    }),
    trustProxy: true,
    exposeHeadRoutes: false,
    // Correlation IDs replace Fastify's numeric request IDs in our logs.
    genReqId: (req) => resolveCorrelationId(req.headers[CORRELATION_HEADER]),
  });

  app.decorateRequest('correlationId', null as unknown as CorrelationId);
  app.decorateRequest('fit', null);
  app.decorateRequest('built', null);
  app.decorateRequest('forwardedTokens', null);
  app.decorateRequest('deadline', null as unknown as AbortController);

  installResponseHeaders(app);
  installBodyGuard(app, {
    limitFor: (request) => {
      const { kind } = request.routeOptions.config;
      if (kind === 'cmd' || kind === 'query') {
        const dispatcher = kind === 'cmd' ? deps.commands : deps.queries;
        const declared = dispatcher.describe(routeName(request, kind))?.maxBodyBytes;
        return declared ?? (kind === 'cmd' ? limits.commandBodyBytes : limits.queryBodyBytes);
      }
      if (kind === 'events') return limits.eventBodyBytes;
      return limits.queryBodyBytes;
    },
  });

  const timers = new WeakMap<FastifyRequest, NodeJS.Timeout>();

  app.addHook('onRequest', (request, reply, done) => {
    // Forwarded Atlassian tokens leave the headers before anything else reads them.
    request.forwardedTokens = takeForwardedTokens(request.raw);
    request.correlationId = request.id as CorrelationId;
    request.deadline = new AbortController();
    // Note: `reply` is thenable — awaiting it in a hook would wait for the response.
    reply.header(CORRELATION_HEADER, request.correlationId);
    const { deadlineMs } = request.routeOptions.config;
    if (deadlineMs !== undefined) {
      const timer = setTimeout(() => {
        request.deadline.abort();
        if (reply.sent) return;
        request.log.warn({ route: request.routeOptions.url, deadlineMs }, 'http.deadline_exceeded');
        const failure = errorResponse('DEPENDENCY_UNAVAILABLE', request.correlationId, {
          retryAfterSeconds: DEPENDENCY_RETRY_AFTER_SECONDS,
        });
        void reply.code(failure.status).headers(failure.headers).send(failure.body);
      }, deadlineMs);
      timer.unref();
      timers.set(request, timer);
    }
    done();
  });

  app.addHook('onResponse', (request, reply, done) => {
    clearTimeout(timers.get(request));
    request.forwardedTokens?.clear();
    const route = request.routeOptions.url ?? UNMATCHED_ROUTE;
    deps.metrics?.record((m) => {
      const labels = { route, status_class: statusClass(reply.statusCode) };
      m.pos_http_requests_total.inc(labels);
      m.pos_http_request_duration_seconds.observe(labels, reply.elapsedTime / 1000);
    });
    request.log.info(
      {
        method: request.method,
        route,
        httpStatus: reply.statusCode,
        durationMs: Math.round(reply.elapsedTime),
      },
      'http.request',
    );
    done();
  });

  /** S1: FIT verification and context derivation, before the body is read (S01-AC-018). */
  const authenticate =
    (tenantBinding: TenantBindingMode) =>
    async (request: FastifyRequest, reply: FastifyReply): Promise<FastifyReply | undefined> => {
      try {
        const fit = await fitVerifier.verify(request.headers.authorization);
        request.fit = fit;
        request.built = await contextBuilder.build({
          fit,
          correlationId: request.correlationId,
          tokens: request.forwardedTokens ?? TokenVault.empty(),
          tenantBinding,
          workspace: {
            workspace: request.headers[WORKSPACE_HEADER],
            persona: request.headers[PERSONA_HEADER],
          },
        });
      } catch (error) {
        if (error instanceof SampleRoutingError) {
          // A verified caller whose workspace headers were refused (judge path A2).
          request.log.warn(
            { reason: error.reason, route: request.routeOptions.url },
            'sample.routing_rejected',
          );
          if (reply.sent) return reply;
          const response = sampleRoutingResponse(error, request.correlationId);
          return reply.code(response.status).headers(response.headers).send(response.body);
        }
        const reason = error instanceof FitVerificationError ? error.reason : 'FIT_MALFORMED';
        const detail = error instanceof FitVerificationError ? error.detail : {};
        deps.metrics?.record((m) => {
          m.pos_fit_verifications_total.inc({ result: 'rejected', reason });
        });
        request.log.warn({ reason, route: request.routeOptions.url, ...detail }, 'fit.rejected');
        if (reply.sent) return reply;
        const { response } = mapError(
          error instanceof FitVerificationError ? error : new FitVerificationError('FIT_MALFORMED'),
          request.correlationId,
        );
        return reply.code(response.status).headers(response.headers).send(response.body);
      }
      const { context, bound } = request.built;
      deps.metrics?.record((m) => {
        m.pos_fit_verifications_total.inc({ result: 'verified', reason: '' });
      });
      request.log.info(
        {
          installationHash: deps.pseudonymize.installationHash(context.installationId),
          cloudHash: deps.pseudonymize.cloudHash(context.cloudId),
          environmentType: context.environment,
          environmentId: request.fit.environment.id,
          principalType: context.principal.type,
          principalHash: deps.pseudonymize.principalHash(context.principal),
          workspace: context.workspace,
          moduleKey: request.fit.moduleKey,
          moduleType: request.fit.moduleType,
          surface: context.surface,
          installationBound: bound,
          forwardedTokens: TOKEN_KINDS.filter((kind) => context.tokens[kind]),
        },
        'fit.verified',
      );
      return undefined;
    };

  registerHealthRoute(app, { ...deps.build, lag: deps.lag });
  registerBusRoute(app, {
    kind: 'query',
    dispatcher: deps.queries,
    authenticate,
    deadlineMs: limits.queryDeadlineMs,
  });
  registerBusRoute(app, {
    kind: 'cmd',
    dispatcher: deps.commands,
    authenticate,
    deadlineMs: limits.commandDeadlineMs,
  });
  registerAgentRoute(app, {
    gateway: deps.agent ?? {
      has: () => false,
      invoke: () => Promise.reject(new Error('no agent')),
    },
    queries: deps.queries,
    commands: deps.commands,
    authenticate,
    sample: (built) => contextBuilder.sampleForAgent(built),
    deadlineMs: limits.queryDeadlineMs,
  });
  registerForgeEventsRoute(app, {
    events: deps.events ?? NO_EVENTS,
    authenticate,
    deadlineMs: limits.eventDeadlineMs,
    ...(deps.metrics === undefined ? {} : { metrics: deps.metrics }),
    onLifecycleCommitted: (key) => {
      contextBuilder.invalidate(key);
    },
  });

  app.setNotFoundHandler(async (request, reply) => {
    const failure = errorResponse('NOT_FOUND', request.correlationId);
    return reply.code(failure.status).send(failure.body);
  });

  app.setErrorHandler(async (error, request, reply) => {
    const { response, unexpected } = mapError(error, request.correlationId);
    if (unexpected) {
      request.log.error({ err: error }, 'http.unhandled_error');
    }
    if (reply.sent) return reply;
    return reply.code(response.status).headers(response.headers).send(response.body);
  });

  return app;
}
