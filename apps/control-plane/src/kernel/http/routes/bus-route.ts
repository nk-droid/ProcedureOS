import type { FastifyReply, FastifyRequest } from 'fastify';
import type { TenantBindingMode } from '../../fit/context-builder.js';
import type { BusRouteKind, KernelServer } from '../types.js';
import type { RouteDispatcher } from '../dispatch.js';
import { errorResponse } from '../error-mapper.js';

export type Authenticate = (
  tenantBinding: TenantBindingMode,
) => (request: FastifyRequest, reply: FastifyReply) => Promise<FastifyReply | undefined>;

export const ROUTE_PARAM: Readonly<Record<BusRouteKind, string>> = {
  cmd: 'commandName',
  query: 'queryName',
};

export function routeName(request: FastifyRequest, kind: BusRouteKind): string {
  const params = request.params as Readonly<Record<string, string | undefined>>;
  return params[ROUTE_PARAM[kind]] ?? '';
}

/**
 * `POST /v1/cmd/{commandName}` and `POST /v1/query/{queryName}` (S02 design §4.1). S1 runs in
 * `onRequest`, before the body is read; an unregistered name is answered `NOT_FOUND` only after
 * authentication, so names cannot be enumerated anonymously.
 */
export function registerBusRoute(
  app: KernelServer,
  options: {
    readonly kind: BusRouteKind;
    readonly dispatcher: RouteDispatcher;
    readonly authenticate: Authenticate;
    readonly deadlineMs: number;
  },
): void {
  const { kind, dispatcher, authenticate } = options;
  app.post(
    `/v1/${kind}/:${ROUTE_PARAM[kind]}`,
    {
      config: { kind, deadlineMs: options.deadlineMs },
      onRequest: (request, reply) => {
        const facts = dispatcher.describe(routeName(request, kind));
        return authenticate(facts?.tenantBinding ?? 'REQUIRED')(request, reply);
      },
    },
    async (request, reply) => {
      const name = routeName(request, kind);
      const built = request.built;
      if (built === null) throw new Error('S1 did not run');
      if (dispatcher.describe(name) === undefined) {
        const failure = errorResponse('NOT_FOUND', request.correlationId);
        return reply.code(failure.status).send(failure.body);
      }
      const result = await dispatcher.dispatch({
        name,
        built,
        body: request.body,
        correlationId: request.correlationId,
        signal: request.deadline.signal,
        log: request.log,
      });
      // The deadline may already have answered.
      if (reply.sent) return reply;
      return reply
        .code(result.status)
        .headers(result.headers ?? {})
        .send(result.body);
    },
  );
}
