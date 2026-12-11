import { z } from 'zod';
import { zId, zInstant, zSafeText } from '../validation/index.js';
import { RolePrincipal } from './assignments.js';
import { CONTROLLED_PERMISSIONS, PERMISSION_KEYS } from './permissions.js';
import type { PermissionKey } from './permissions.js';
import { ROLE_MAPPING_KEY_PATTERN } from './role-mapping.js';

/*
 * Role mappings (S03 design §4.5–4.6, T03-017): the commands that create, change and archive a
 * mapping and add or remove its members, the mapping queries, and the audit payloads of those
 * administrative changes. Payloads are the `payload` / `params` of the S02 envelopes.
 */

/**
 * A role-mapping key in its only form (S03-DR-037): a case variant such as `Finance-Approvers` is
 * `VALIDATION_FAILED`, never folded to another mapping.
 */
export const zRoleMappingKey = z.string().max(64).regex(ROLE_MAPPING_KEY_PATTERN);

/** What a mapping is bound to in PDL: approval nodes, task nodes, or both. */
export const ROLE_MAPPING_PURPOSES = ['APPROVAL', 'TASK', 'BOTH'] as const;
export type RoleMappingPurpose = (typeof ROLE_MAPPING_PURPOSES)[number];

/** Most required permissions one mapping carries (`role_mappings_permissions_ck`). */
export const MAX_ROLE_MAPPING_REQUIRED_PERMISSIONS = 50;

/**
 * The permissions whoever acts through a mapping must also hold when a create names none
 * (S03-DR-037): `approval.decide` for approval mappings, nothing for task mappings. `BOTH` binds
 * approvals too, so it takes the approval default.
 */
export const DEFAULT_REQUIRED_PERMISSIONS: Readonly<
  Record<RoleMappingPurpose, readonly PermissionKey[]>
> = {
  APPROVAL: ['approval.decide'],
  TASK: [],
  BOTH: ['approval.decide'],
};

const controlled: ReadonlySet<string> = new Set(CONTROLLED_PERMISSIONS);

/**
 * Membership can qualify someone for a CONTROLLED decision (S03-DR-034, S03-DR-059): the mapping
 * binds approvals, or requires a controlled permission of whoever acts through it.
 */
export function roleMappingBindsControlled(mapping: {
  readonly purpose: RoleMappingPurpose;
  readonly requiredPermissions: readonly string[];
}): boolean {
  return (
    mapping.purpose !== 'TASK' || mapping.requiredPermissions.some((key) => controlled.has(key))
  );
}

const zMappingName = zSafeText(80, { min: 1 });
const zMappingDescription = zSafeText(500);
/** Catalog keys; a command drops duplicates and stores them sorted. */
const zRequiredPermissions = z
  .array(z.enum(PERMISSION_KEYS))
  .max(MAX_ROLE_MAPPING_REQUIRED_PERMISSIONS);
const zReason = zSafeText(500, { min: 1 });

/**
 * `createRoleMapping` — `roles.manage`. `requiredPermissions` defaults per purpose
 * ({@link DEFAULT_REQUIRED_PERMISSIONS}). A key the tenant already has, active or archived, is
 * `VALIDATION_FAILED` (`CUSTOM:KEY_TAKEN` / `CUSTOM:KEY_ARCHIVED`): an archived key is never
 * reused, so a procedure still naming it stays `UNMAPPED` (S03-DR-040).
 */
export const CreateRoleMappingPayload = z.strictObject({
  key: zRoleMappingKey,
  name: zMappingName,
  description: zMappingDescription.optional(),
  purpose: z.enum(ROLE_MAPPING_PURPOSES),
  requiredPermissions: zRequiredPermissions.optional(),
});
export type CreateRoleMappingPayload = z.output<typeof CreateRoleMappingPayload>;

/** The result of `createRoleMapping`, `updateRoleMapping` and `archiveRoleMapping`. */
export const RoleMappingChangeResult = z.strictObject({
  roleMappingId: zId('rmp'),
  /** The version holding the change; the current one when nothing the policy records changed. */
  policyVersionId: zId('apv'),
});
export type RoleMappingChangeResult = z.output<typeof RoleMappingChangeResult>;

/**
 * `updateRoleMapping` — `roles.manage`; `expected` names the `role_mapping`. Omitted fields keep
 * their value, except that a new `purpose` without `requiredPermissions` takes that purpose's
 * defaults. The key never changes. An archived mapping is `VALIDATION_FAILED`.
 */
export const UpdateRoleMappingPayload = z.strictObject({
  key: zRoleMappingKey,
  name: zMappingName.optional(),
  description: zMappingDescription.optional(),
  purpose: z.enum(ROLE_MAPPING_PURPOSES).optional(),
  requiredPermissions: zRequiredPermissions.optional(),
});
export type UpdateRoleMappingPayload = z.output<typeof UpdateRoleMappingPayload>;

/**
 * `archiveRoleMapping` — `roles.manage`; `expected` names the `role_mapping`. Resolution answers
 * `UNMAPPED` from then on (S03-DR-040); members are kept as they are. Archiving twice is
 * `PRECONDITION_FAILED`.
 */
export const ArchiveRoleMappingPayload = z.strictObject({ key: zRoleMappingKey });
export type ArchiveRoleMappingPayload = z.output<typeof ArchiveRoleMappingPayload>;

/**
 * `addRoleMappingMember` — `roles.manage`. A user or group joins the mapping tenant-wide for
 * `[validFrom, validUntil)`; `memberDecisionGrant` (groups only) lets a group member decide for
 * the mapping (S03-DR-039). An identical active member is returned as it is; one with the other
 * decision grant is replaced.
 */
export const AddRoleMappingMemberPayload = z.strictObject({
  mappingKey: zRoleMappingKey,
  principal: RolePrincipal,
  memberDecisionGrant: z.boolean().optional(),
  validFrom: zInstant.optional(),
  validUntil: zInstant.optional(),
});
export type AddRoleMappingMemberPayload = z.output<typeof AddRoleMappingMemberPayload>;

export const AddRoleMappingMemberResult = z.strictObject({
  roleMemberId: zId('rmb'),
  policyVersionId: zId('apv'),
  /** `false` when an identical active member already existed: its ID is returned. */
  created: z.boolean(),
});
export type AddRoleMappingMemberResult = z.output<typeof AddRoleMappingMemberResult>;

/** `removeRoleMappingMember` — `roles.manage`; `expected` names the `role_member`. */
export const RemoveRoleMappingMemberPayload = z.strictObject({
  roleMemberId: zId('rmb'),
  reason: zReason,
});
export type RemoveRoleMappingMemberPayload = z.output<typeof RemoveRoleMappingMemberPayload>;

export const RemoveRoleMappingMemberResult = z.strictObject({
  roleMemberId: zId('rmb'),
  policyVersionId: zId('apv'),
});
export type RemoveRoleMappingMemberResult = z.output<typeof RemoveRoleMappingMemberResult>;

/** The aggregate `updateRoleMapping` and `archiveRoleMapping` name in `expected`. */
export const ROLE_MAPPING_AGGREGATE = 'role_mapping';

/** A role mapping (`listRoleMappings` item; the head of `getRoleMapping`). */
export const RoleMappingView = z.strictObject({
  id: zId('rmp'),
  key: zRoleMappingKey,
  name: z.string().min(1).max(80),
  description: z.string().max(500),
  purpose: z.enum(ROLE_MAPPING_PURPOSES),
  requiredPermissions: zRequiredPermissions,
  status: z.enum(['ACTIVE', 'ARCHIVED']),
  /** Membership can qualify for a CONTROLLED decision ({@link roleMappingBindsControlled}). */
  controlled: z.boolean(),
  /** Active members now, users and groups. */
  activeMemberCount: z.number().int().min(0),
  createdBy: z.string().min(1).max(400),
  createdAt: zInstant,
  updatedAt: zInstant,
  revision: z.number().int().min(1),
});
export type RoleMappingView = z.output<typeof RoleMappingView>;

/** `listRoleMappings` — `roles.manage`; ordered by key. */
export const ListRoleMappingsParams = z.strictObject({
  includeArchived: z.boolean().optional(),
});
export type ListRoleMappingsParams = z.output<typeof ListRoleMappingsParams>;

/** Most members `getRoleMapping` lists; past it `membersTruncated` is set. */
export const MAX_ROLE_MAPPING_MEMBERS_LISTED = 500;

/** `getRoleMapping` — `roles.manage`; an archived mapping is shown too. */
export const GetRoleMappingParams = z.strictObject({
  mappingKey: zRoleMappingKey,
  /** List removed members as well, as history. */
  includeRemovedMembers: z.boolean().optional(),
});
export type GetRoleMappingParams = z.output<typeof GetRoleMappingParams>;

/** One member of a role mapping, as `getRoleMapping` lists it. */
export const RoleMappingMemberView = z.strictObject({
  id: zId('rmb'),
  principal: RolePrincipal,
  /** CONFIDENTIAL, presentation only; may be missing. */
  displayName: z.string().max(256).optional(),
  memberDecisionGrant: z.boolean(),
  validFrom: zInstant,
  validUntil: zInstant.optional(),
  status: z.enum(['ACTIVE', 'REVOKED']),
  /** `ACTIVE` and within its validity now. */
  effective: z.boolean(),
  grantedBy: z.string().min(1).max(400),
  grantedAt: zInstant,
  revokedBy: z.string().min(1).max(400).optional(),
  revokedAt: zInstant.optional(),
  revision: z.number().int().min(1),
});
export type RoleMappingMemberView = z.output<typeof RoleMappingMemberView>;

/** The `getRoleMapping` result: the mapping and its members by ID (oldest first). */
export const GetRoleMappingResult = RoleMappingView.extend({
  members: z.array(RoleMappingMemberView).max(MAX_ROLE_MAPPING_MEMBERS_LISTED),
  membersTruncated: z.boolean(),
});
export type GetRoleMappingResult = z.output<typeof GetRoleMappingResult>;

/** `ADMIN` audit actions of the mapping commands. */
export const ROLE_MAPPING_CREATED_AUDIT_ACTION = 'iam.roleMapping.created';
export const ROLE_MAPPING_UPDATED_AUDIT_ACTION = 'iam.roleMapping.updated';
export const ROLE_MAPPING_ARCHIVED_AUDIT_ACTION = 'iam.roleMapping.archived';
export const ROLE_MAPPING_MEMBER_ADDED_AUDIT_ACTION = 'iam.roleMapping.memberAdded';
export const ROLE_MAPPING_MEMBER_REMOVED_AUDIT_ACTION = 'iam.roleMapping.memberRemoved';

/** Payload of {@link ROLE_MAPPING_CREATED_AUDIT_ACTION}. */
export const RoleMappingCreatedAuditPayload = z.strictObject({
  roleMappingId: zId('rmp'),
  key: zRoleMappingKey,
  name: z.string().min(1).max(80),
  purpose: z.enum(ROLE_MAPPING_PURPOSES),
  requiredPermissions: zRequiredPermissions,
  policyVersionId: zId('apv'),
});
export type RoleMappingCreatedAuditPayload = z.output<typeof RoleMappingCreatedAuditPayload>;

/** The fields an `updateRoleMapping` can change. */
export const ROLE_MAPPING_UPDATABLE_FIELDS = [
  'name',
  'description',
  'purpose',
  'requiredPermissions',
] as const;

/** Payload of {@link ROLE_MAPPING_UPDATED_AUDIT_ACTION}: what changed, and the values now. */
export const RoleMappingUpdatedAuditPayload = z.strictObject({
  roleMappingId: zId('rmp'),
  key: zRoleMappingKey,
  changedFields: z.array(z.enum(ROLE_MAPPING_UPDATABLE_FIELDS)).min(1).max(4),
  name: z.string().min(1).max(80),
  purpose: z.enum(ROLE_MAPPING_PURPOSES),
  requiredPermissions: zRequiredPermissions,
  policyVersionId: zId('apv'),
});
export type RoleMappingUpdatedAuditPayload = z.output<typeof RoleMappingUpdatedAuditPayload>;

/** Payload of {@link ROLE_MAPPING_ARCHIVED_AUDIT_ACTION}. */
export const RoleMappingArchivedAuditPayload = z.strictObject({
  roleMappingId: zId('rmp'),
  key: zRoleMappingKey,
  policyVersionId: zId('apv'),
});
export type RoleMappingArchivedAuditPayload = z.output<typeof RoleMappingArchivedAuditPayload>;

/** Payload of {@link ROLE_MAPPING_MEMBER_ADDED_AUDIT_ACTION}. */
export const RoleMappingMemberAddedAuditPayload = z.strictObject({
  roleMemberId: zId('rmb'),
  mappingKey: zRoleMappingKey,
  principal: RolePrincipal,
  memberDecisionGrant: z.boolean(),
  validFrom: zInstant,
  validUntil: zInstant.nullable(),
  policyVersionId: zId('apv'),
  /**
   * `ADMIN_SELF_GRANT_CONTROLLED` found the caller adding themselves, or a group they belong to,
   * to a mapping that binds controlled decisions (S03-DR-059): recorded while the rule is not
   * enforced (R1).
   */
  selfGrantOfControlledMapping: z.boolean(),
});
export type RoleMappingMemberAddedAuditPayload = z.output<
  typeof RoleMappingMemberAddedAuditPayload
>;

/** Payload of {@link ROLE_MAPPING_MEMBER_REMOVED_AUDIT_ACTION}. */
export const RoleMappingMemberRemovedAuditPayload = z.strictObject({
  roleMemberId: zId('rmb'),
  mappingKey: zRoleMappingKey,
  principal: RolePrincipal,
  reason: zReason,
  policyVersionId: zId('apv'),
});
export type RoleMappingMemberRemovedAuditPayload = z.output<
  typeof RoleMappingMemberRemovedAuditPayload
>;
