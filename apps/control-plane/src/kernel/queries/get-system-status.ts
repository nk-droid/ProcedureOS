import { GetSystemStatusRequest, SystemStatus } from '@procedureos/contracts';
import type { Environment } from '@procedureos/contracts';
import { AUTHENTICATED_ONLY, defineQuery } from '@procedureos/kernel';

export type SystemInfo = {
  readonly version: string;
  readonly buildSha: string;
  readonly environment: Environment;
};

/** The body limit S01 declared for this query; its envelope has empty params. */
export const GET_SYSTEM_STATUS_MAX_BODY_BYTES = 4_096;

/**
 * `getSystemStatus` (S02 design §5.6; IF-02 contract unchanged): proves the Forge → control plane
 * invocation was verified and carries no tenant data. `tenantBinding: 'OPTIONAL'` lets it answer
 * installations not yet bound to a tenant, without a database transaction.
 */
export function getSystemStatusQuery(info: SystemInfo) {
  return defineQuery({
    name: 'getSystemStatus',
    params: GetSystemStatusRequest.shape.params,
    kind: 'GET',
    result: SystemStatus,
    permission: AUTHENTICATED_ONLY,
    allowedPrincipals: ['USER', 'AGENT_ON_BEHALF_OF_USER', 'APP'],
    tenantBinding: 'OPTIONAL',
    handler: ({ trusted, now }) =>
      Promise.resolve({
        service: 'procedureos-control-plane',
        version: info.version,
        buildSha: info.buildSha,
        environment: info.environment,
        invocation: {
          verified: true,
          surface: trusted.surface,
          principalType: trusted.principal.type,
          installationBound: trusted.tenantId !== null,
        },
        serverTime: now,
      }),
  });
}
