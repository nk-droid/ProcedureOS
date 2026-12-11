import { ListRoleAssignmentsParams, RoleAssignmentView } from '@procedureos/contracts';
import { defineQuery } from '@procedureos/kernel';
import { listAssignments, readRoleByKey } from '../../infra/role-assignment-repository.js';
import { assignmentView } from './views.js';

/**
 * `listRoleAssignments` (S03 design §4.6): role assignments, of one role or one principal when
 * asked, revoked ones only on request. `roles.manage`, users only. Ordered and paged by ID
 * (oldest first). Display names are presentation only.
 */
export function listRoleAssignmentsQuery() {
  return defineQuery({
    name: 'listRoleAssignments',
    params: ListRoleAssignmentsParams,
    kind: 'LIST',
    result: RoleAssignmentView,
    permission: 'roles.manage',
    allowedPrincipals: ['USER'],
    // `principal` filters by grantee; it is not a claim about the caller (S02-DR-008).
    identityFieldAllowList: ['principal'],
    sort: { keys: [], direction: 'asc' },

    async handler({ trusted, tx, now }, { roleKey, principal, includeRevoked }, page) {
      let roleId: string | undefined;
      if (roleKey !== undefined) {
        const role = await readRoleByKey(tx, trusted.tenantId, roleKey);
        if (role === null) return [];
        roleId = role.id;
      }
      const after = page.after?.[0];
      const rows = await listAssignments(tx, trusted.tenantId, {
        ...(roleId === undefined ? {} : { roleId }),
        ...(principal === undefined ? {} : { principal }),
        includeRevoked: includeRevoked === true,
        after: typeof after === 'string' ? after : null,
        limit: page.fetch,
      });
      return rows.map((row) => assignmentView(row, now));
    },
  });
}
