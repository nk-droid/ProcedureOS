import { GetMyCapabilitiesParams, GetMyCapabilitiesResult } from '@procedureos/contracts';
import { AUTHENTICATED_ONLY, defineQuery } from '@procedureos/kernel';
import type { CapabilitiesService } from './capabilities.js';

/**
 * `getMyCapabilities` (S03 design §5.7, §7): any authenticated user, or an agent on a user's
 * behalf, asks what it may do on up to 100 resources, plus the tenant-level permissions for
 * navigation. Invisible resources are omitted and counted. The answer is advisory: every command
 * is authorized again. The S9 permission is `AUTHENTICATED_ONLY` because the answer is about the
 * caller itself, so it is registered as a kernel query (the module registry refuses that
 * permission).
 */
export function getMyCapabilitiesQuery(
  capabilities: Pick<CapabilitiesService, 'getMyCapabilities'>,
) {
  return defineQuery({
    name: 'getMyCapabilities',
    params: GetMyCapabilitiesParams,
    kind: 'GET',
    result: GetMyCapabilitiesResult,
    permission: AUTHENTICATED_ONLY,
    handler: async ({ trusted, tx }, params) => {
      const map = await capabilities.getMyCapabilities(trusted, params.resources, {
        includeTenant: params.includeTenant === true,
        tx,
      });
      return { ...map, resources: [...map.resources] };
    },
  });
}
