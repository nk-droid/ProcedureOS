import { z } from 'zod';
import { zId, zInstant } from '../validation/index.js';
import { zAtlassianAccountId } from './settings.js';
import { TENANT_STATUSES } from './status.js';

/** Forge lifecycle notifications the forwarder relays (S03 design §5.2) [VERIFY: SPK-01]. */
export const LIFECYCLE_EVENT_KINDS = ['installed', 'upgraded', 'uninstalled'] as const;
export type LifecycleEventKind = (typeof LIFECYCLE_EVENT_KINDS)[number];

/** Forge app versions: `major.minor.patch`, optionally with a pre-release or build suffix. */
export const APP_VERSION_PATTERN = /^\d{1,9}\.\d{1,9}\.\d{1,9}(?:[-+][0-9A-Za-z.+-]{1,64})?$/;
export const zAppVersion = z.string().max(96).regex(APP_VERSION_PATTERN);

const lifecycleMeta = {
  /** The Forge event ID when the platform sends one; ingress deduplicates by it. */
  eventId: z
    .string()
    .max(128)
    .regex(/^[A-Za-z0-9][A-Za-z0-9:._-]*$/)
    .optional(),
  occurredAt: zInstant.optional(),
};

/*
 * Bodies the Forge forwarder posts to `/v1/events/forge/lifecycle-{kind}` (S03 design §4.5).
 * Installation, site, app and environment come from the verified FIT, never from the body
 * (S03-DR-003). Field availability follows the Forge lifecycle payload [VERIFY: SPK-01].
 */

export const LifecycleInstalledPayload = z.strictObject({
  ...lifecycleMeta,
  appVersion: zAppVersion,
  /** The installing user, if the payload names one (S03-DR-028) [VERIFY: SPK-01]. */
  installerAccountId: zAtlassianAccountId.optional(),
});
export type LifecycleInstalledPayload = z.output<typeof LifecycleInstalledPayload>;

export const LifecycleUpgradedPayload = z.strictObject({
  ...lifecycleMeta,
  appVersion: zAppVersion,
  previousAppVersion: zAppVersion.optional(),
});
export type LifecycleUpgradedPayload = z.output<typeof LifecycleUpgradedPayload>;

export const LifecycleUninstalledPayload = z.strictObject({ ...lifecycleMeta });
export type LifecycleUninstalledPayload = z.output<typeof LifecycleUninstalledPayload>;

export const LIFECYCLE_PAYLOADS = {
  installed: LifecycleInstalledPayload,
  upgraded: LifecycleUpgradedPayload,
  uninstalled: LifecycleUninstalledPayload,
} as const satisfies Record<LifecycleEventKind, z.ZodType>;

export const RegisterInstallationResult = z.strictObject({
  tenantId: zId('tnt'),
  installationId: zId('ins'),
  created: z.boolean(),
});
export type RegisterInstallationResult = z.output<typeof RegisterInstallationResult>;

export const RecordInstallationUpgradedResult = z.strictObject({ tenantId: zId('tnt') });
export type RecordInstallationUpgradedResult = z.output<typeof RecordInstallationUpgradedResult>;

export const RecordInstallationUninstalledResult = z.strictObject({
  tenantStatus: z.enum(TENANT_STATUSES),
});
export type RecordInstallationUninstalledResult = z.output<
  typeof RecordInstallationUninstalledResult
>;
