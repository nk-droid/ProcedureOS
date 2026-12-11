import type { HealthStatus } from '@procedureos/contracts';
import type { KernelServer } from '../types.js';
import { ok } from '../envelope.js';
import { errorResponse } from '../error-mapper.js';
import { MAX_HEALTHY_LAG_MS } from '../event-loop.js';
import type { LagProbe } from '../event-loop.js';

/**
 * `GET /v1/health` (S02-DR-125): public liveness. 200 while the event loop keeps up, 503 when its
 * lag reaches 1 s; never reports dependency state (that is `/v1/ready` on the admin port).
 */
export function registerHealthRoute(
  app: KernelServer,
  deps: { readonly version: string; readonly buildSha: string; readonly lag: LagProbe },
): void {
  app.get('/v1/health', { config: { kind: 'health' } }, async (request, reply) => {
    if (deps.lag.lagMs() >= MAX_HEALTHY_LAG_MS) {
      const failure = errorResponse('DEPENDENCY_UNAVAILABLE', request.correlationId, {
        retryAfterSeconds: 1,
      });
      return reply.code(failure.status).headers(failure.headers).send(failure.body);
    }
    const health: HealthStatus = {
      status: 'ok',
      service: 'procedureos-control-plane',
      version: deps.version,
      buildSha: deps.buildSha,
    };
    return reply.send(ok(health, request.correlationId));
  });
}
