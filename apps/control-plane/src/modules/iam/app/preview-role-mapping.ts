import { PreviewRoleMappingParams, PreviewRoleMappingResult } from '@procedureos/contracts';
import { defineQuery } from '@procedureos/kernel';
import type { RoleMappingResolver } from './role-mapping-resolver.js';

/**
 * `previewRoleMapping` (S03 design §4.6, §5.6): an administrator with `roles.manage` sees who a
 * role mapping names now, with display names, and on request each group's members as Atlassian
 * lets them see them. Users only: an agent never browses the tenant's people. A case variant of a
 * key fails validation; an unknown or archived key answers `UNMAPPED`.
 */
export function previewRoleMappingQuery(
  roleMappings: Pick<RoleMappingResolver, 'previewRoleMapping'>,
) {
  return defineQuery({
    name: 'previewRoleMapping',
    params: PreviewRoleMappingParams,
    kind: 'GET',
    result: PreviewRoleMappingResult,
    permission: 'roles.manage',
    allowedPrincipals: ['USER'],
    handler: async ({ trusted, tx, now }, params) => {
      const preview = await roleMappings.previewRoleMapping(trusted, params.mappingKey, now, {
        expandGroups: params.expandGroups === true,
        tx,
      });
      return {
        ...preview,
        requiredPermissions: [...preview.requiredPermissions],
        users: [...preview.users],
        groups: [...preview.groups],
      };
    },
  });
}
