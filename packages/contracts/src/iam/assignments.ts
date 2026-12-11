import { z } from 'zod';
import {
  ACCOUNT_TYPES,
  ATLASSIAN_ACCOUNT_ID_PATTERN,
  TENANT_USER_STATUSES,
} from '../tenancy/status.js';
import { zId, zInstant, zSafeText } from '../validation/index.js';
import { GRANT_CONSTRAINTS, PERMISSION_KEYS } from './permissions.js';

/*
 * Role assignments (S03 design §4.5–4.6, T03-013): the `assignRole` and `revokeRoleAssignment`
 * payloads and results, the role, assignment and directory queries, and the audit payloads of the
 * administrative changes. Payloads are the `payload` / `params` of the S02 envelopes.
 */

/** Template keys and R2 custom role keys (S03-DR-036). */
export const ROLE_KEY_PATTERN = /^[A-Z][A-Z0-9_]{2,47}$/;
export const zRoleKey = z.string().max(48).regex(ROLE_KEY_PATTERN);

/** Atlassian account IDs and stable group IDs (S03-DR-024), as `role_members.principal_id` holds them. */
export const zPrincipalId = z.string().max(128).regex(ATLASSIAN_ACCOUNT_ID_PATTERN);

export const ROLE_PRINCIPAL_TYPES = ['USER', 'GROUP'] as const;
export type RolePrincipalType = (typeof ROLE_PRINCIPAL_TYPES)[number];

/** Who holds a role: an Atlassian account or an Atlassian group, by stable ID. */
export const RolePrincipal = z.strictObject({
  type: z.enum(ROLE_PRINCIPAL_TYPES),
  id: zPrincipalId,
});
export type RolePrincipal = z.output<typeof RolePrincipal>;

/** Where a role applies (S03-DR-033); `ORG_UNIT` arrives with R3. */
export const AssignmentScope = z.discriminatedUnion('kind', [
  z.strictObject({ kind: z.literal('TENANT') }),
  z.strictObject({ kind: z.literal('PROCEDURE'), id: zId('prc') }),
]);
export type AssignmentScope = z.output<typeof AssignmentScope>;

const zReason = zSafeText(500, { min: 1 });

/**
 * `assignRole` — `roles.manage`. The validity is `[validFrom, validUntil)`; `validFrom` defaults to
 * the command's time, `scope` to the tenant. An identical active assignment is returned as it is.
 */
export const AssignRolePayload = z.strictObject({
  roleKey: zRoleKey,
  principal: RolePrincipal,
  scope: AssignmentScope.optional(),
  validFrom: zInstant.optional(),
  validUntil: zInstant.optional(),
});
export type AssignRolePayload = z.output<typeof AssignRolePayload>;

export const AssignRoleResult = z.strictObject({
  roleMemberId: zId('rmb'),
  policyVersionId: zId('apv'),
  /** `false` when an identical active assignment already existed: its ID is returned. */
  created: z.boolean(),
});
export type AssignRoleResult = z.output<typeof AssignRoleResult>;

/**
 * `revokeRoleAssignment` — `roles.manage`; `expected` names the `role_member`. Revoking the last
 * active user holder of `tenant.admin` is `PRECONDITION_FAILED` (`pos.iam.lastAdmin`, S03-DR-029).
 */
export const RevokeRoleAssignmentPayload = z.strictObject({
  roleMemberId: zId('rmb'),
  reason: zReason,
});
export type RevokeRoleAssignmentPayload = z.output<typeof RevokeRoleAssignmentPayload>;

export const RevokeRoleAssignmentResult = z.strictObject({ policyVersionId: zId('apv') });
export type RevokeRoleAssignmentResult = z.output<typeof RevokeRoleAssignmentResult>;

/** The aggregate `revokeRoleAssignment` names in `expected`. */
export const ROLE_MEMBER_AGGREGATE = 'role_member';

/** A role with its grants (`listRoles` item, `getRole` result). */
export const RoleView = z.strictObject({
  id: zId('rol'),
  key: zRoleKey,
  name: z.string().min(1).max(80),
  description: z.string().max(500),
  kind: z.enum(['TEMPLATE', 'CUSTOM']),
  templateVersion: z.number().int().min(1).optional(),
  status: z.enum(['ACTIVE', 'ARCHIVED']),
  permissions: z
    .array(z.strictObject({ key: z.enum(PERMISSION_KEYS), constraint: z.enum(GRANT_CONSTRAINTS) }))
    .max(PERMISSION_KEYS.length),
  /** The role grants a CONTROLLED permission (S03-DR-034). */
  controlled: z.boolean(),
  /** Active assignments now, users and groups. */
  activeAssignmentCount: z.number().int().min(0),
  revision: z.number().int().min(1),
});
export type RoleView = z.output<typeof RoleView>;

/** `listRoles` — `roles.manage`; ordered by key. */
export const ListRolesParams = z.strictObject({
  includeArchived: z.boolean().optional(),
});
export type ListRolesParams = z.output<typeof ListRolesParams>;

/** `getRole` — `roles.manage`. */
export const GetRoleParams = z.strictObject({ roleKey: zRoleKey });
export type GetRoleParams = z.output<typeof GetRoleParams>;

export const ROLE_ASSIGNMENT_STATUSES = ['ACTIVE', 'REVOKED'] as const;

/** One assignment of a role (`listRoleAssignments` item). */
export const RoleAssignmentView = z.strictObject({
  id: zId('rmb'),
  roleKey: zRoleKey,
  principal: RolePrincipal,
  /** CONFIDENTIAL, presentation only; may be missing. */
  displayName: z.string().max(256).optional(),
  scope: AssignmentScope,
  validFrom: zInstant,
  validUntil: zInstant.optional(),
  status: z.enum(ROLE_ASSIGNMENT_STATUSES),
  /** `ACTIVE` and within its validity now. */
  effective: z.boolean(),
  grantedBy: z.string().min(1).max(400),
  grantedAt: zInstant,
  revokedBy: z.string().min(1).max(400).optional(),
  revokedAt: zInstant.optional(),
  revision: z.number().int().min(1),
});
export type RoleAssignmentView = z.output<typeof RoleAssignmentView>;

/** `listRoleAssignments` — `roles.manage`; ordered by assignment ID (oldest first). */
export const ListRoleAssignmentsParams = z.strictObject({
  roleKey: zRoleKey.optional(),
  principal: RolePrincipal.optional(),
  includeRevoked: z.boolean().optional(),
});
export type ListRoleAssignmentsParams = z.output<typeof ListRoleAssignmentsParams>;

/** A directory entry (`listTenantUsers` item): no emails are stored or shown (S03-DR-023). */
export const TenantUserView = z.strictObject({
  accountId: zPrincipalId,
  accountType: z.enum(ACCOUNT_TYPES),
  status: z.enum(TENANT_USER_STATUSES),
  /** CONFIDENTIAL, presentation only; may be missing. */
  displayName: z.string().max(256).optional(),
  firstSeenAt: zInstant,
  lastSeenAt: zInstant.optional(),
});
export type TenantUserView = z.output<typeof TenantUserView>;

/** `listTenantUsers` — `roles.manage`; ordered by account ID. */
export const ListTenantUsersParams = z.strictObject({
  status: z.enum(TENANT_USER_STATUSES).optional(),
});
export type ListTenantUsersParams = z.output<typeof ListTenantUsersParams>;

/** Most users and groups one `searchPrincipals` call returns, each. */
export const MAX_PRINCIPAL_SEARCH_RESULTS = 20;

/** `searchPrincipals` — `roles.manage`; 2–64 characters, no control characters. */
export const SearchPrincipalsParams = z.strictObject({
  query: zSafeText(64, { min: 2 }),
});
export type SearchPrincipalsParams = z.output<typeof SearchPrincipalsParams>;

/** Where a search result came from: the tenant's directory, or Atlassian as the caller. */
export const PRINCIPAL_SEARCH_SOURCES = ['DIRECTORY', 'ATLASSIAN'] as const;

/** How the Atlassian half of a search went; the directory half always answers. */
export const ATLASSIAN_SEARCH_STATUSES = ['OK', 'UNAVAILABLE'] as const;

export const SearchPrincipalsResult = z.strictObject({
  users: z
    .array(
      z.strictObject({
        accountId: zPrincipalId,
        displayName: z.string().max(256).optional(),
        accountType: z.enum(ACCOUNT_TYPES).optional(),
        active: z.boolean().optional(),
        source: z.enum(PRINCIPAL_SEARCH_SOURCES),
      }),
    )
    .max(MAX_PRINCIPAL_SEARCH_RESULTS),
  groups: z
    .array(
      z.strictObject({
        groupId: zPrincipalId,
        displayName: z.string().max(256).optional(),
      }),
    )
    .max(MAX_PRINCIPAL_SEARCH_RESULTS),
  atlassian: z.enum(ATLASSIAN_SEARCH_STATUSES),
});
export type SearchPrincipalsResult = z.output<typeof SearchPrincipalsResult>;

/** `ADMIN` audit action of an assignment that granted a role. */
export const ROLE_ASSIGNED_AUDIT_ACTION = 'iam.role.assigned';
/** `ADMIN` audit action of a revocation. */
export const ROLE_ASSIGNMENT_REVOKED_AUDIT_ACTION = 'iam.role.revoked';

/** Payload of {@link ROLE_ASSIGNED_AUDIT_ACTION}. */
export const RoleAssignedAuditPayload = z.strictObject({
  roleMemberId: zId('rmb'),
  roleKey: zRoleKey,
  principal: RolePrincipal,
  scope: AssignmentScope,
  validFrom: zInstant,
  validUntil: zInstant.nullable(),
  policyVersionId: zId('apv'),
  /**
   * `ADMIN_SELF_GRANT_CONTROLLED` found a self-grant of a controlled role (S03-DR-059): recorded
   * for the admin overview while the rule is not enforced (R1).
   */
  selfGrantOfControlledRole: z.boolean(),
});
export type RoleAssignedAuditPayload = z.output<typeof RoleAssignedAuditPayload>;

/** Payload of {@link ROLE_ASSIGNMENT_REVOKED_AUDIT_ACTION}. */
export const RoleAssignmentRevokedAuditPayload = z.strictObject({
  roleMemberId: zId('rmb'),
  roleKey: zRoleKey,
  principal: RolePrincipal,
  reason: zReason,
  policyVersionId: zId('apv'),
});
export type RoleAssignmentRevokedAuditPayload = z.output<typeof RoleAssignmentRevokedAuditPayload>;
