import { z } from 'zod';
import { zInstant, zKey } from '../validation/index.js';
import { CAPABILITY_STATES } from './capabilities.js';
import { PERMISSION_KEYS, ROLE_TEMPLATE_KEYS } from './permissions.js';
import { ResourceRef } from './resource.js';
import { ROLE_MAPPING_KEY_PATTERN, ROLE_MAPPING_STATUSES } from './role-mapping.js';

/*
 * Params and results of the iam queries (S03 design §4.6). Params are the `params` of the S02
 * query envelope.
 */

/** Most resources one `getMyCapabilities` call evaluates (S03-DR-049); more is `VALIDATION_FAILED`. */
export const MAX_CAPABILITY_RESOURCES = 100;

/** `getMyCapabilities` — any authenticated principal; advisory, every command re-checks. */
export const GetMyCapabilitiesParams = z.strictObject({
  resources: z.array(ResourceRef).max(MAX_CAPABILITY_RESOURCES),
  /** Also evaluate the tenant-level permissions, for navigation. */
  includeTenant: z.boolean().optional(),
});
export type GetMyCapabilitiesParams = z.output<typeof GetMyCapabilitiesParams>;

const zPermissionKey = z.enum(PERMISSION_KEYS);
const zCapabilityState = z.enum(CAPABILITY_STATES);

/** The `getMyCapabilities` result: a `CapabilityMap`. */
export const GetMyCapabilitiesResult = z.strictObject({
  policyVersionId: z.string().min(1).max(64),
  evaluatedAt: zInstant,
  principal: z.string().min(1).max(256),
  tenant: z.partialRecord(zPermissionKey, zCapabilityState),
  resources: z
    .array(
      z.strictObject({
        ref: ResourceRef,
        actions: z.partialRecord(
          zPermissionKey,
          z.strictObject({
            state: zCapabilityState,
            reasonKey: z
              .string()
              .max(128)
              .regex(/^pos\./)
              .optional(),
            remediationRoleKey: z.union([zKey, z.enum(ROLE_TEMPLATE_KEYS)]).optional(),
          }),
        ),
      }),
    )
    .max(MAX_CAPABILITY_RESOURCES),
  omittedCount: z.number().int().min(0).max(MAX_CAPABILITY_RESOURCES),
});
export type GetMyCapabilitiesResult = z.output<typeof GetMyCapabilitiesResult>;

/**
 * A role-mapping key in its only form (S03-DR-037): a case variant such as `Finance-Approvers` is
 * `VALIDATION_FAILED`, never folded to another mapping.
 */
const zRoleMappingKey = z.string().max(64).regex(ROLE_MAPPING_KEY_PATTERN);

/** `previewRoleMapping` — `roles.manage`; group expansion reads Atlassian as the caller. */
export const PreviewRoleMappingParams = z.strictObject({
  mappingKey: zRoleMappingKey,
  /** List each group's members (≤ 200 per group, at most 20 groups; S03-DR-038). */
  expandGroups: z.boolean().optional(),
});
export type PreviewRoleMappingParams = z.output<typeof PreviewRoleMappingParams>;

/** Most users and groups one preview lists. */
export const MAX_ROLE_MAPPING_PREVIEW_USERS = 10_000;
export const MAX_ROLE_MAPPING_PREVIEW_GROUPS = 1_000;

const zPrincipalId = z.string().min(1).max(128);
const zDisplayName = z.string().max(256).optional();

/** The `previewRoleMapping` result: a `RoleMappingPreview`. */
export const PreviewRoleMappingResult = z.strictObject({
  mappingKey: zRoleMappingKey,
  mappingId: z.string().min(1).max(64).optional(),
  status: z.enum(ROLE_MAPPING_STATUSES),
  policyVersionId: z.string().min(1).max(64),
  resolvedAt: zInstant,
  requiredPermissions: z.array(zPermissionKey).max(PERMISSION_KEYS.length),
  users: z
    .array(
      z.strictObject({
        accountId: zPrincipalId,
        via: z.enum(['DIRECT', 'GROUP']),
        groupId: zPrincipalId.optional(),
        memberDecisionGrant: z.boolean(),
        active: z.boolean(),
        displayName: zDisplayName,
      }),
    )
    .max(MAX_ROLE_MAPPING_PREVIEW_USERS),
  groups: z
    .array(
      z.strictObject({
        groupId: zPrincipalId,
        memberDecisionGrant: z.boolean(),
        expanded: z.boolean(),
        truncated: z.boolean(),
        displayName: zDisplayName,
      }),
    )
    .max(MAX_ROLE_MAPPING_PREVIEW_GROUPS),
});
export type PreviewRoleMappingResult = z.output<typeof PreviewRoleMappingResult>;
