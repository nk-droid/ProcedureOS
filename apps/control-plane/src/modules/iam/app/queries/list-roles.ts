import { ListRolesParams, RoleView } from '@procedureos/contracts';
import { defineQuery } from '@procedureos/kernel';
import { countEffectiveAssignments, readRoles } from '../../infra/role-assignment-repository.js';
import { byKey, roleView } from './views.js';

/**
 * `listRoles` (S03 design §4.6): the tenant's roles with their grants and how many assignments
 * apply now. `roles.manage`, users only; others see their own roles through `getMyCapabilities`.
 * Ordered and paged by key.
 */
export function listRolesQuery() {
  return defineQuery({
    name: 'listRoles',
    params: ListRolesParams,
    kind: 'LIST',
    result: RoleView,
    permission: 'roles.manage',
    allowedPrincipals: ['USER'],
    // The key identifies a role within the tenant: it is the `id` of the keyset.
    sort: { keys: [], direction: 'asc' },
    cursorKey: (item) => [item.key],

    async handler({ trusted, tx, now }, { includeArchived }, page) {
      const after = page.after?.[0];
      const roles = (
        await readRoles(tx, trusted.tenantId, { includeArchived: includeArchived === true })
      )
        .sort(byKey)
        .filter((role) => typeof after !== 'string' || role.key > after)
        .slice(0, page.fetch);
      const counts = await countEffectiveAssignments(tx, trusted.tenantId, now);
      return roles.map((role) => roleView(role, counts.get(role.id) ?? 0));
    },
  });
}
