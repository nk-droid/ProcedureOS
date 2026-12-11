import { z } from 'zod';
import { defineEvent } from '../events.js';
import { zId } from '../validation/index.js';
import { RolePrincipal, zRoleKey } from './assignments.js';
import { POLICY_CHANGE_CAUSES } from './policy.js';
import { ROLE_MAPPING_KEY_PATTERN } from './role-mapping.js';

/**
 * A tenant's authorization policy has a new version (S03 design §4.7, §5.5). Consumers drop
 * cached capabilities and decisions for the tenant.
 */
export const AuthorizationPolicyChanged = defineEvent({
  type: 'AuthorizationPolicyChanged',
  schemaVersion: 1,
  producer: 'S03',
  data: z.strictObject({
    policyVersionId: zId('apv'),
    versionNo: z.number().int().min(1).max(Number.MAX_SAFE_INTEGER),
    cause: z.enum(POLICY_CHANGE_CAUSES),
  }),
});

/**
 * A role or role-mapping membership was granted, revoked or changed (S03 design §4.7). The new
 * policy version is the one that holds the change.
 */
export const RoleAssignmentChanged = defineEvent({
  type: 'RoleAssignmentChanged',
  schemaVersion: 1,
  producer: 'S03',
  data: z.strictObject({
    targetKind: z.enum(['ROLE', 'ROLE_MAPPING']),
    /** A role key, or a role-mapping key. */
    targetKey: z.union([zRoleKey, z.string().max(64).regex(ROLE_MAPPING_KEY_PATTERN)]),
    roleMemberId: zId('rmb'),
    principal: RolePrincipal,
    change: z.enum(['GRANTED', 'REVOKED', 'UPDATED']),
    policyVersionId: zId('apv'),
  }),
});

export const IAM_EVENTS = [AuthorizationPolicyChanged, RoleAssignmentChanged] as const;
