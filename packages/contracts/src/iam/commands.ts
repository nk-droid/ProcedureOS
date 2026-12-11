import { z } from 'zod';
import { zInstant, zKey } from '../validation/index.js';
import { CAPABILITY_STATES } from './capabilities.js';
import { PERMISSION_KEYS, ROLE_TEMPLATE_KEYS } from './permissions.js';
import { ResourceRef } from './resource.js';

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
