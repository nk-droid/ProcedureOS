import { z } from 'zod';
import { ENVIRONMENTS } from '../context.js';
import { zHttpsUrl, zId, zInstant, zSafeText } from '../validation/index.js';
import { TENANT_SETTINGS_FIELDS } from './events.js';
import { zAppVersion } from './lifecycle.js';
import {
  APP_CONTEXT_GRANT_CLASSES,
  AppContextScope,
  DemoDataOptions,
  EnvironmentOverrides,
  ORG_NAME_MAX_LENGTH,
  TenantSettingsFull,
  TenantSettingsPatch,
  zAppContextGrantId,
} from './settings.js';
import { ATLASSIAN_PRODUCTS, CLOUD_ID_PATTERN, INSTALLATION_STATUSES } from './status.js';

/*
 * Payloads and results of the tenancy commands and queries (S03 design §4.5–4.6). Payloads are
 * the `payload` / `params` of the S02 envelopes; mutating commands also carry `idempotencyKey`
 * and, where noted, `expected` revisions in the envelope.
 */

const zReason = zSafeText(500, { min: 1 });

/** `updateTenantSettings` — `tenant.settings.manage`; `expected` on `tenant_settings`. */
export const UpdateTenantSettingsPayload = z.strictObject({ patch: TenantSettingsPatch });
export type UpdateTenantSettingsPayload = z.output<typeof UpdateTenantSettingsPayload>;
export const UpdateTenantSettingsResult = z.strictObject({
  settings: TenantSettingsFull,
  revision: z.number().int().min(1),
});
export type UpdateTenantSettingsResult = z.output<typeof UpdateTenantSettingsResult>;

/** The aggregate `updateTenantSettings` names in `expected`, with the tenant's ID as its ID. */
export const TENANT_SETTINGS_AGGREGATE = 'tenant_settings';

/** `ADMIN` audit action of an `updateTenantSettings` that changed something (S03-DR-015). */
export const TENANT_SETTINGS_UPDATED_AUDIT_ACTION = 'tenancy.settings.updated';

/** A setting's value in the audited diff: text settings and `weekStart`. */
const zSettingValue = z.union([z.string().max(ORG_NAME_MAX_LENGTH * 4), z.number().int()]);

/**
 * Payload of {@link TENANT_SETTINGS_UPDATED_AUDIT_ACTION}: the field-level diff, in
 * `TENANT_SETTINGS_FIELDS` order. Values are recorded for INTERNAL-class fields only (all the
 * presentation settings, `orgName` included); any other field is listed by name alone.
 */
export const TenantSettingsUpdatedAuditPayload = z.strictObject({
  revision: z.number().int().min(2),
  changes: z
    .array(
      z.strictObject({
        field: z.enum(TENANT_SETTINGS_FIELDS),
        before: zSettingValue.optional(),
        after: zSettingValue.optional(),
      }),
    )
    .min(1)
    .max(TENANT_SETTINGS_FIELDS.length),
});
export type TenantSettingsUpdatedAuditPayload = z.output<typeof TenantSettingsUpdatedAuditPayload>;

/** `setEnvironmentOverrides` — `tenant.settings.manage`; replaces the whitelisted overrides. */
export const SetEnvironmentOverridesPayload = z.strictObject({ overrides: EnvironmentOverrides });
export type SetEnvironmentOverridesPayload = z.output<typeof SetEnvironmentOverridesPayload>;

/** `setDemoDataOptions` — `demo.manage` (S03-DR-019). */
export const SetDemoDataOptionsPayload = DemoDataOptions;
export type SetDemoDataOptionsPayload = z.output<typeof SetDemoDataOptionsPayload>;

/** Result of the settings commands other than `updateTenantSettings`. */
export const TenantSettingsResult = z.strictObject({ settings: TenantSettingsFull });
export type TenantSettingsResult = z.output<typeof TenantSettingsResult>;

/** `addAppContextGrant` — `tenant.admin`; bumps the policy version (S03-DR-021). */
export const AddAppContextGrantPayload = z.strictObject({
  operationClass: z.enum(APP_CONTEXT_GRANT_CLASSES),
  scope: AppContextScope,
  expiresAt: zInstant.optional(),
});
export type AddAppContextGrantPayload = z.output<typeof AddAppContextGrantPayload>;

/** `revokeAppContextGrant` — `tenant.admin`. */
export const RevokeAppContextGrantPayload = z.strictObject({
  grantId: zAppContextGrantId,
  reason: zReason,
});
export type RevokeAppContextGrantPayload = z.output<typeof RevokeAppContextGrantPayload>;

export const AppContextGrantResult = z.strictObject({
  grantId: zAppContextGrantId,
  policyVersionId: zId('apv'),
});
export type AppContextGrantResult = z.output<typeof AppContextGrantResult>;

/** `claimTenantAdministration` — a precondition (site or product admin), not a permission. */
export const ClaimTenantAdministrationPayload = z.strictObject({});
export const ClaimTenantAdministrationResult = z.strictObject({
  roleMemberId: zId('rmb'),
  policyVersionId: zId('apv'),
});
export type ClaimTenantAdministrationResult = z.output<typeof ClaimTenantAdministrationResult>;

/** `ADMIN` audit action of a successful `claimTenantAdministration` (S03-DR-028). */
export const TENANT_ADMINISTRATION_CLAIMED_AUDIT_ACTION = 'tenancy.administration.claimed';

/** How a claim was verified: the caller administers the Atlassian site or Jira, as Atlassian says. */
export const ADMINISTRATION_CLAIM_VERIFICATIONS = ['SITE_OR_PRODUCT_ADMIN'] as const;

/** Payload of {@link TENANT_ADMINISTRATION_CLAIMED_AUDIT_ACTION}. */
export const TenantAdministrationClaimedAuditPayload = z.strictObject({
  roleMemberId: zId('rmb'),
  policyVersionId: zId('apv'),
  verifiedBy: z.enum(ADMINISTRATION_CLAIM_VERIFICATIONS),
});
export type TenantAdministrationClaimedAuditPayload = z.output<
  typeof TenantAdministrationClaimedAuditPayload
>;

/** `setTenantStatus` — `SYSTEM_JOB` with an `ops:*` job key only (S03 design §5.1). */
export const SetTenantStatusPayload = z.strictObject({
  status: z.enum(['SUSPENDED', 'ACTIVE']),
  reason: zSafeText(200, { min: 1 }),
  ticketRef: z
    .string()
    .max(64)
    .regex(/^[A-Za-z0-9][A-Za-z0-9._#:-]*$/),
});
export type SetTenantStatusPayload = z.output<typeof SetTenantStatusPayload>;
export const SetTenantStatusResult = z.strictObject({ status: z.enum(['SUSPENDED', 'ACTIVE']) });
export type SetTenantStatusResult = z.output<typeof SetTenantStatusResult>;

/** `getTenantSettings`, `getInstallationDetails` and `getAdminHealthOverview` take no params. */
export const NoTenancyParams = z.strictObject({});

/** `getInstallationDetails` — `tenant.admin` or `integrations.manage` (S03 design §4.6). */
export const InstallationDetails = z.strictObject({
  tenantId: zId('tnt'),
  environment: z.enum(ENVIRONMENTS),
  cloudId: z.string().max(64).regex(CLOUD_ID_PATTERN),
  siteUrl: zHttpsUrl({ allowedHosts: ['*.atlassian.net', '*.jira.com'] }).optional(),
  installations: z
    .array(
      z.strictObject({
        installationId: zId('ins'),
        product: z.enum(ATLASSIAN_PRODUCTS),
        appVersion: zAppVersion.optional(),
        status: z.enum(INSTALLATION_STATUSES),
        installedAt: zInstant.optional(),
        lastSeenAt: zInstant.optional(),
      }),
    )
    .max(16),
  dataRegion: z
    .string()
    .max(64)
    .regex(/^[a-z0-9]+:[a-z0-9-]+$/),
  policyVersionNo: z.number().int().min(0),
});
export type InstallationDetails = z.output<typeof InstallationDetails>;
