import { GetRoleParams, RoleView } from '@procedureos/contracts';
import { DomainRejection, defineQuery } from '@procedureos/kernel';
import {
  countEffectiveAssignments,
  readRoleByKey,
} from '../../infra/role-assignment-repository.js';
import { roleFacts } from '../role-assignments.js';
import { roleView } from './views.js';

/** `getRole` (S03 design §4.6): one role by key. `roles.manage` on the role, users only. */
export function getRoleQuery() {
  return defineQuery({
    name: 'getRole',
    params: GetRoleParams,
    kind: 'GET',
    result: RoleView,
    permission: 'roles.manage',
    allowedPrincipals: ['USER'],

    async resource(tx, { roleKey }, ctx) {
      const role = await readRoleByKey(tx, ctx.tenantId, roleKey);
      return role === null
        ? null
        : { ref: { kind: 'ROLE', id: role.id }, facts: roleFacts(role, ctx.receivedAt) };
    },

    async handler({ trusted, tx, now }, { roleKey }) {
      const role = await readRoleByKey(tx, trusted.tenantId, roleKey);
      if (role === null) throw new DomainRejection('NOT_FOUND', { reason: 'ROLE_NOT_FOUND' });
      const counts = await countEffectiveAssignments(tx, trusted.tenantId, now);
      return roleView(role, counts.get(role.id) ?? 0);
    },
  });
}
