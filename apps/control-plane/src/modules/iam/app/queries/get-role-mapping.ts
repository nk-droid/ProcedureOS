import {
  GetRoleMappingParams,
  GetRoleMappingResult,
  MAX_ROLE_MAPPING_MEMBERS_LISTED,
} from '@procedureos/contracts';
import { DomainRejection, defineQuery } from '@procedureos/kernel';
import {
  countEffectiveMappingMembers,
  listMappingMembers,
  readRoleMappingByKey,
} from '../../infra/role-mapping-repository.js';
import { mappingResource } from '../role-mappings.js';
import { mappingMemberView, roleMappingView } from './views.js';

/**
 * `getRoleMapping` (S03 design §4.6, T03-017): one mapping by key, archived or not, with its
 * members by ID (oldest first, at most {@link MAX_ROLE_MAPPING_MEMBERS_LISTED}), removed ones on
 * request. Each member carries the ID and revision `removeRoleMappingMember` names. `roles.manage`
 * on the mapping, users only. Display names are presentation only; `previewRoleMapping` shows who
 * the mapping resolves to.
 */
export function getRoleMappingQuery() {
  return defineQuery({
    name: 'getRoleMapping',
    params: GetRoleMappingParams,
    kind: 'GET',
    result: GetRoleMappingResult,
    permission: 'roles.manage',
    allowedPrincipals: ['USER'],

    async resource(tx, { mappingKey }, ctx) {
      const mapping = await readRoleMappingByKey(tx, ctx.tenantId, mappingKey);
      return mapping === null ? null : mappingResource(mapping, ctx.receivedAt);
    },

    async handler({ trusted, tx, now }, { mappingKey, includeRemovedMembers }) {
      const mapping = await readRoleMappingByKey(tx, trusted.tenantId, mappingKey);
      if (mapping === null) {
        throw new DomainRejection('NOT_FOUND', { reason: 'ROLE_MAPPING_NOT_FOUND' });
      }
      const members = await listMappingMembers(tx, trusted.tenantId, {
        mappingId: mapping.id,
        includeRevoked: includeRemovedMembers === true,
        limit: MAX_ROLE_MAPPING_MEMBERS_LISTED + 1,
      });
      const counts = await countEffectiveMappingMembers(tx, trusted.tenantId, now);
      return {
        ...roleMappingView(mapping, counts.get(mapping.id) ?? 0),
        members: members
          .slice(0, MAX_ROLE_MAPPING_MEMBERS_LISTED)
          .map((member) => mappingMemberView(member, now)),
        membersTruncated: members.length > MAX_ROLE_MAPPING_MEMBERS_LISTED,
      };
    },
  });
}
