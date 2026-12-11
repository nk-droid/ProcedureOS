import { ListRoleMappingsParams, RoleMappingView } from '@procedureos/contracts';
import { defineQuery } from '@procedureos/kernel';
import {
  countEffectiveMappingMembers,
  readRoleMappings,
} from '../../infra/role-mapping-repository.js';
import { byMappingKey } from '../role-mappings.js';
import { roleMappingView } from './views.js';

/**
 * `listRoleMappings` (S03 design §4.6, T03-017): the tenant's role mappings with their purpose,
 * required permissions and how many members apply now; archived ones on request. `roles.manage`,
 * users only. Ordered and paged by key. (The `procedure.author` keys-and-names projection for
 * designer binding pickers arrives with the designer.)
 */
export function listRoleMappingsQuery() {
  return defineQuery({
    name: 'listRoleMappings',
    params: ListRoleMappingsParams,
    kind: 'LIST',
    result: RoleMappingView,
    permission: 'roles.manage',
    allowedPrincipals: ['USER'],
    // The key identifies a mapping within the tenant: it is the `id` of the keyset.
    sort: { keys: [], direction: 'asc' },
    cursorKey: (item) => [item.key],

    async handler({ trusted, tx, now }, { includeArchived }, page) {
      const after = page.after?.[0];
      const mappings = (
        await readRoleMappings(tx, trusted.tenantId, { includeArchived: includeArchived === true })
      )
        .sort(byMappingKey)
        .filter((mapping) => typeof after !== 'string' || mapping.key > after)
        .slice(0, page.fetch);
      const counts = await countEffectiveMappingMembers(tx, trusted.tenantId, now);
      return mappings.map((mapping) => roleMappingView(mapping, counts.get(mapping.id) ?? 0));
    },
  });
}
