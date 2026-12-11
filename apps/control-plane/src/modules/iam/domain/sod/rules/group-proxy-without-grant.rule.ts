import { permissionMeta } from '@procedureos/contracts';
import type { SodRule } from '../rule.js';

/**
 * S03-DR-039/056: a controlled decision bound to a role mapping needs a direct membership or a
 * group membership with a decision grant; a group alone only lets its members perform tasks.
 */
export const groupProxyWithoutGrant: SodRule = {
  key: 'GROUP_PROXY_WITHOUT_GRANT',
  procedureForbids: () => false,
  evaluate: ({ permission, membership }) => {
    if (membership === null || !permissionMeta(permission).controlled) return 'NOT_APPLICABLE';
    return membership.via === 'GROUP' && !membership.memberDecisionGrant ? 'VIOLATION' : 'PASS';
  },
};
