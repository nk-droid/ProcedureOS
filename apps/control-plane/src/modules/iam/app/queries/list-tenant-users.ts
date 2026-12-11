import { ListTenantUsersParams, TenantUserView } from '@procedureos/contracts';
import { defineQuery } from '@procedureos/kernel';
import { listTenantUsers } from '../../infra/role-assignment-repository.js';
import { tenantUserView } from './views.js';

/**
 * `listTenantUsers` (S03 design §4.6): the tenant's principal directory, no emails (S03-DR-023).
 * `roles.manage`, users only. Ordered and paged by account ID.
 */
export function listTenantUsersQuery() {
  return defineQuery({
    name: 'listTenantUsers',
    params: ListTenantUsersParams,
    kind: 'LIST',
    result: TenantUserView,
    permission: 'roles.manage',
    allowedPrincipals: ['USER'],
    sort: { keys: [], direction: 'asc' },
    cursorKey: (item) => [item.accountId],

    async handler({ trusted, tx }, { status }, page) {
      const after = page.after?.[0];
      const rows = await listTenantUsers(tx, trusted.tenantId, {
        ...(status === undefined ? {} : { status }),
        after: typeof after === 'string' ? after : null,
        limit: page.fetch,
      });
      return rows.map(tenantUserView);
    },
  });
}
