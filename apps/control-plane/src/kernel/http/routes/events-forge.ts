import type { ForgeEventAccepted, TenantResolverKey } from '@procedureos/contracts';
import { KernelInvariantError } from '@procedureos/kernel';
import type {
  ForgeEventIngress,
  ForgeEventKind,
  ForgeEventOutcome,
  ForgeEventRegistry,
  LifecycleInstallation,
} from '@procedureos/kernel';
import type { FastifyReply, FastifyRequest } from 'fastify';
import { asLifecycleContext } from '../../fit/context-builder.js';
import type { BuiltContext } from '../../fit/context-builder.js';
import type { FitDerivedContext } from '../../fit/types.js';
import type { MetricRecorder } from '../../metrics.js';
import { ok } from '../envelope.js';
import { errorResponse } from '../error-mapper.js';
import type { KernelServer } from '../types.js';
import type { Authenticate } from './bus-route.js';

export const EVENT_KIND_PARAM = 'eventKind';
export const FORGE_EVENTS_ROUTE = `/v1/events/forge/:${EVENT_KIND_PARAM}`;

/** What the events route serves: the sealed kinds and the ingress that records them. */
export type ForgeEventsDeps = {
  readonly registry: ForgeEventRegistry;
  readonly ingress: Pick<ForgeEventIngress, 'receive' | 'receiveLifecycle'>;
};

export type ForgeEventsRouteOptions = {
  readonly events: ForgeEventsDeps;
  readonly authenticate: Authenticate;
  readonly deadlineMs: number;
  readonly metrics?: MetricRecorder;
  /**
   * Drops the cached tenant resolution of an installation once a lifecycle event for it committed,
   * so a reinstalled or newly provisioned tenant binds the next request at once.
   */
  readonly onLifecycleCommitted: (key: TenantResolverKey) => void;
};

type InboundResult = 'ACCEPTED' | 'DUPLICATE' | 'REJECTED';

function kindName(request: FastifyRequest): string {
  const params = request.params as Readonly<Record<string, string | undefined>>;
  return params[EVENT_KIND_PARAM] ?? '';
}

function installationOf(fit: FitDerivedContext): LifecycleInstallation {
  return {
    cloudId: fit.cloudId,
    environmentId: fit.environment.id,
    installationId: fit.installationId,
    appId: fit.appId,
    moduleType: fit.moduleType,
  };
}

function receive(
  events: ForgeEventsDeps,
  kind: ForgeEventKind,
  built: BuiltContext,
  fit: FitDerivedContext,
  body: unknown,
): Promise<ForgeEventOutcome> {
  switch (kind.handling) {
    case 'LIFECYCLE':
      return events.ingress.receiveLifecycle(
        asLifecycleContext(built.context),
        installationOf(fit),
        kind,
        body,
      );
    case 'PROCESSOR':
      if (!built.bound) {
        throw new KernelInvariantError('forge_events.unbound', 'product events need a tenant');
      }
      return events.ingress.receive(built.context, kind, body);
  }
}

/**
 * `POST /v1/events/forge/{eventKind}` (S02 design §4.1, §5.11; S02-DR-095, S02-AC-034). A Forge
 * trigger function posts a compact event with its invocation token; which module key and claims
 * that token carries for triggers is unverified [VERIFY: SPK-01, SPK-03]. S1 runs before the body
 * is read: product kinds need a bound tenant (an uninstalled tenant's event gets 401), lifecycle
 * kinds are not resolved at all and S03's handler binds the tenant (PA-S02-05). An unregistered
 * kind is answered `NOT_FOUND` after authentication, a surface the kind does not accept
 * `FORBIDDEN`, an invalid payload `VALIDATION_FAILED` with a `security.invalid_event_payload` log
 * and nothing recorded. A new event gets 202, a redelivery 200 with `duplicate: true`.
 */
export function registerForgeEventsRoute(
  app: KernelServer,
  options: ForgeEventsRouteOptions,
): void {
  const { events, authenticate, metrics } = options;
  const count = (kind: string, result: InboundResult) => {
    metrics?.record((m) => {
      m.pos_inbound_events_total.inc({ source: 'FORGE_EVENT', event_kind: kind, result });
    });
  };

  app.post(
    FORGE_EVENTS_ROUTE,
    {
      config: { kind: 'events', deadlineMs: options.deadlineMs },
      onRequest: (request, reply) => {
        const kind = events.registry.get(kindName(request));
        return authenticate(kind?.handling === 'LIFECYCLE' ? 'NONE' : 'REQUIRED')(request, reply);
      },
    },
    async (request, reply): Promise<FastifyReply> => {
      const { built, fit, correlationId } = request;
      if (built === null || fit === null) throw new Error('S1 did not run');
      const route = FORGE_EVENTS_ROUTE;
      const kind = events.registry.get(kindName(request));
      const fail = (code: Parameters<typeof errorResponse>[0], extra = {}) => {
        const failure = errorResponse(code, correlationId, extra);
        return reply.sent ? reply : reply.code(failure.status).send(failure.body);
      };
      if (kind === undefined) return fail('NOT_FOUND');

      const { surface } = built.context;
      if (!kind.surfaces.includes(surface)) {
        count(kind.kind, 'REJECTED');
        request.log.warn(
          { eventKind: kind.kind, surface, route },
          'security.event_surface_refused',
        );
        return fail('FORBIDDEN');
      }

      const outcome = await receive(events, kind, built, fit, request.body);
      switch (outcome.result) {
        case 'ACCEPTED':
        case 'DUPLICATE': {
          count(kind.kind, outcome.result);
          const { receipt } = outcome;
          if (kind.handling === 'LIFECYCLE') {
            options.onLifecycleCommitted({
              cloudId: fit.cloudId,
              environmentId: fit.environment.id,
              installationId: fit.installationId,
            });
          }
          request.log.info(
            {
              eventKind: kind.kind,
              inboundId: receipt.inboundId,
              tenantId: receipt.tenantId,
              result: outcome.result,
              count: receipt.deliveryCount,
            },
            'event.received',
          );
          if (reply.sent) return reply;
          const result: ForgeEventAccepted = { accepted: true, duplicate: receipt.duplicate };
          return reply.code(receipt.duplicate ? 200 : 202).send(ok(result, correlationId));
        }
        case 'REJECTED':
          count(kind.kind, 'REJECTED');
          metrics?.record((m) => {
            m.pos_security_signals_total.inc({ signal: 'INVALID_EVENT_PAYLOAD' });
          });
          request.log.warn(
            {
              eventKind: kind.kind,
              route,
              // Paths and codes only: never a submitted value (S02-DR-120).
              fieldErrorPaths: outcome.fieldErrors.map(({ path, code }) => ({ path, code })),
            },
            'security.invalid_event_payload',
          );
          return fail('VALIDATION_FAILED', { fieldErrors: outcome.fieldErrors });
        case 'REFUSED':
          // The lifecycle handler found no tenant to bind: as for any unbound installation.
          count(kind.kind, 'REJECTED');
          request.log.warn(
            { eventKind: kind.kind, route, reason: 'FIT_INSTALLATION_UNKNOWN' },
            'fit.rejected',
          );
          return fail('UNAUTHENTICATED');
      }
    },
  );
}
