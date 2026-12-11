import { z } from 'zod';
import { zId, zInstant, zKey, zSafeText } from '../validation/index.js';

/*
 * Feature flags (S02-DR-110/111, S02 design §3.6, §4.4, §5.13). A flag gates a feature per tenant;
 * it never switches off authorization, auditing, tenant isolation or any other security control
 * (S02-DR-016). Tenants change their overrides with `setFeatureFlag` and read them with
 * `listFeatureFlags`; global values are set by operators only.
 */

/** Flag keys, e.g. `pos.designer.aiDrafts`. */
export const FLAG_KEY_PATTERN = /^pos\.[a-z0-9]+(\.[a-zA-Z0-9]+)+$/;
export const FLAG_KEY_MAX_LENGTH = 128;
export const zFlagKey = z.string().max(FLAG_KEY_MAX_LENGTH).regex(FLAG_KEY_PATTERN);

/** Variant names of a variant flag, e.g. `compact` or `two-column`. */
export const FLAG_VARIANT_PATTERN = /^[a-z][a-zA-Z0-9_-]{0,63}$/;
export const zFlagVariant = z.string().max(64).regex(FLAG_VARIANT_PATTERN);

/** A variant flag offers at most this many variants. */
export const MAX_FLAG_VARIANTS = 16;

export const FLAG_TYPES = ['boolean', 'variant'] as const;
export type FlagType = (typeof FLAG_TYPES)[number];

/** Where an effective value came from: the tenant's override, the global row or the code default. */
export const FLAG_SOURCES = ['TENANT', 'GLOBAL', 'DEFAULT'] as const;
export type FlagSource = (typeof FLAG_SOURCES)[number];

/** A stored or effective flag value; its `type` matches the flag's definition. */
export const FlagValue = z.discriminatedUnion('type', [
  z.strictObject({ type: z.literal('boolean'), enabled: z.boolean() }),
  z.strictObject({ type: z.literal('variant'), variant: zFlagVariant }),
]);
export type FlagValue = z.output<typeof FlagValue>;

/** The aggregate name of a tenant override in `expected` and revision keys (`feature_flag:<id>`). */
export const FEATURE_FLAG_AGGREGATE = 'feature_flag';

/** Why a flag was changed (S02 design §4.4): 10 to 500 characters. */
export const zFlagReason = zSafeText(500, { min: 10 });

/**
 * `setFeatureFlag` — `tenant.settings.manage`. Sets the caller's tenant override of `key`; `null`
 * deletes it, so the global value or the default applies again. When an override exists, the
 * envelope must name it in `expected` (`{ aggregate: 'feature_flag', id, revision }`).
 */
export const SetFeatureFlagPayload = z.strictObject({
  key: zFlagKey,
  value: FlagValue.nullable(),
  reason: zFlagReason,
});
export type SetFeatureFlagPayload = z.output<typeof SetFeatureFlagPayload>;

/** The override after the change; `{ flagId: null, revision: 0 }` when none remains. */
export const SetFeatureFlagResult = z.strictObject({
  flagId: zId('ffl').nullable(),
  revision: z.number().int().min(0),
});
export type SetFeatureFlagResult = z.output<typeof SetFeatureFlagResult>;

/** `listFeatureFlags` — `tenant.settings.manage`; every defined flag, by key. */
export const ListFeatureFlagsParams = z.strictObject({ prefix: zKey.optional() });
export type ListFeatureFlagsParams = z.output<typeof ListFeatureFlagsParams>;

/** One flag as `listFeatureFlags` shows it to the caller's tenant. */
export const FeatureFlagView = z.strictObject({
  key: zFlagKey,
  type: z.enum(FLAG_TYPES),
  /** The value commands of this tenant see now. */
  effective: FlagValue,
  source: z.enum(FLAG_SOURCES),
  /** The tenant's override, when one exists: name it in `setFeatureFlag`'s `expected`. */
  flagId: zId('ffl').optional(),
  revision: z.number().int().min(1).optional(),
  /** Owning spec, e.g. `S09`. */
  owner: z
    .string()
    .max(3)
    .regex(/^S\d{2}$/),
  description: z.string().max(500),
  /** After this instant the flag evaluates to its default: its rollout is over. */
  expiresAt: zInstant.optional(),
  /** The variants a variant flag offers. */
  variants: z.array(zFlagVariant).max(MAX_FLAG_VARIANTS).optional(),
});
export type FeatureFlagView = z.output<typeof FeatureFlagView>;

/** Payload of the `ADMIN` audit row `kernel.flag.set`: the override before and after. */
export const FlagSetAuditPayload = z.strictObject({
  key: zFlagKey,
  before: FlagValue.nullable(),
  after: FlagValue.nullable(),
  reason: zFlagReason,
});
export type FlagSetAuditPayload = z.output<typeof FlagSetAuditPayload>;
