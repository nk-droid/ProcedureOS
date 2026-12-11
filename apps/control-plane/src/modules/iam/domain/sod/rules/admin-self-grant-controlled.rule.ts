import { overlaps } from '../rule.js';
import type { SodRule } from '../rule.js';

/**
 * S03-DR-059: a principal does not grant themselves, directly or through a group they belong to,
 * a role carrying a CONTROLLED permission, nor membership of a role mapping that binds controlled
 * decisions. `DISABLED` in R1, so a violation is only recorded (and flagged by the assignment's or
 * member's audit record); T03-048 enforces it in R2.
 */
export const adminSelfGrantControlled: SodRule = {
  key: 'ADMIN_SELF_GRANT_CONTROLLED',
  procedureForbids: () => false,
  evaluate: ({ permission, subjects, facts }) => {
    if (
      permission !== 'roles.manage' ||
      (facts.kind !== 'ROLE' && facts.kind !== 'ROLE_MAPPING') ||
      facts.grantee === undefined
    ) {
      return 'NOT_APPLICABLE';
    }
    if (!facts.grantsControlled) return 'PASS';
    const { grantee } = facts;
    const selfGrant =
      (grantee.type === 'USER' && subjects.includes(grantee.id)) ||
      overlaps(subjects, grantee.memberAccountIds);
    return selfGrant ? 'VIOLATION' : 'PASS';
  },
};
