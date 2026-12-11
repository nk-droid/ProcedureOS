import { GetSystemStatusRequest } from '@procedureos/contracts';
import type { Clock, Environment, SystemStatus } from '@procedureos/contracts';
import { stripClientIdentityFields } from '@procedureos/kernel';
import type { RouteDispatcher } from '../http/dispatch.js';
import { errorResponse } from '../http/error-mapper.js';
import { ok } from '../http/envelope.js';
import { fieldErrorsFromZod } from '../http/field-errors.js';

export type SystemInfo = {
  readonly version: string;
  readonly buildSha: string;
  readonly environment: Environment;
};

/**
 * Interim query dispatcher serving only `getSystemStatus` (IF-02 contract unchanged). T02-020/022
 * replace it with the query bus and a `defineQuery` definition (`tenantBinding: OPTIONAL`).
 */
export function interimQueries(info: SystemInfo, clock: Clock): RouteDispatcher {
  return {
    describe: (name) =>
      name === 'getSystemStatus' ? { tenantBinding: 'OPTIONAL', maxBodyBytes: 4_096 } : undefined,

    dispatch: ({ built, body: raw, correlationId, log }) => {
      const { envelope: body, stripped } = stripClientIdentityFields(raw, { bodyKey: 'params' });
      if (stripped.length > 0) {
        log.warn({ correlationId, fields: stripped }, 'security.client_identity_field');
      }
      const parsed = GetSystemStatusRequest.safeParse(body);
      if (!parsed.success) {
        const failure = errorResponse('VALIDATION_FAILED', correlationId, {
          fieldErrors: fieldErrorsFromZod(parsed.error.issues, body),
        });
        return Promise.resolve(failure);
      }
      const status: SystemStatus = {
        service: 'procedureos-control-plane',
        version: info.version,
        buildSha: info.buildSha,
        environment: info.environment,
        invocation: {
          verified: true,
          surface: built.context.surface,
          principalType: built.context.principal.type,
          installationBound: built.bound,
        },
        serverTime: clock.now(),
      };
      return Promise.resolve({ status: 200, body: ok(status, correlationId) });
    },
  };
}
