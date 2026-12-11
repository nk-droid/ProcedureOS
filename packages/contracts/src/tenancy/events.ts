import { z } from 'zod';
import { ENVIRONMENTS } from '../context.js';
import { defineEvent } from '../events.js';
import { zId } from '../validation/index.js';
import { zAppVersion } from './lifecycle.js';
import {
  ATLASSIAN_PRODUCTS,
  CLOUD_ID_PATTERN,
  PROVISIONING_SOURCES,
  TENANT_STATUSES,
  UNINSTALL_DETECTION_SOURCES,
} from './status.js';

/** Message keys such as `pos.tenant.notActive` (the S00 catalog form). */
const REASON_KEY_PATTERN = /^pos\.[a-z]+\.[a-z][a-zA-Z]*$/;

/** Fields `TenantSettingsChanged` may list; values never travel in the event. */
export const TENANT_SETTINGS_FIELDS = [
  'orgName',
  'timezone',
  'defaultLanguage',
  'dateFormat',
  'timeFormat',
  'weekStart',
  'demoDataEnabled',
  'demoNamespacesAllowed',
  'aiAssistanceEnabled',
  'appContextGrants',
  'environmentOverrides',
  'publicationPolicy',
  'uninstallGraceDays',
] as const;
export type TenantSettingsField = (typeof TENANT_SETTINGS_FIELDS)[number];

/** A tenant or installation was provisioned or reactivated (S03 design §4.7). */
export const TenantInstalled = defineEvent({
  type: 'TenantInstalled',
  schemaVersion: 1,
  producer: 'S03',
  data: z.strictObject({
    installationId: zId('ins'),
    cloudId: z.string().max(64).regex(CLOUD_ID_PATTERN),
    environment: z.enum(ENVIRONMENTS),
    product: z.enum(ATLASSIAN_PRODUCTS),
    appVersion: zAppVersion.optional(),
    provisionedVia: z.enum(PROVISIONING_SOURCES),
    reinstall: z.boolean(),
  }),
});

/** An installation moved to a newer app version (S03-DR-009). */
export const TenantUpgraded = defineEvent({
  type: 'TenantUpgraded',
  schemaVersion: 1,
  producer: 'S03',
  data: z.strictObject({
    installationId: zId('ins'),
    appVersion: zAppVersion,
    previousAppVersion: zAppVersion.optional(),
  }),
});

/** An installation was uninstalled; `tenantStatus` shows whether the tenant followed. */
export const TenantUninstalled = defineEvent({
  type: 'TenantUninstalled',
  schemaVersion: 1,
  producer: 'S03',
  data: z.strictObject({
    installationId: zId('ins'),
    tenantStatus: z.enum(TENANT_STATUSES),
    detectedBy: z.enum(UNINSTALL_DETECTION_SOURCES),
  }),
});

/** Settings changed (S03-DR-015): field names only, so consumers re-read what they need. */
export const TenantSettingsChanged = defineEvent({
  type: 'TenantSettingsChanged',
  schemaVersion: 1,
  producer: 'S03',
  data: z.strictObject({
    changedFields: z
      .array(z.enum(TENANT_SETTINGS_FIELDS))
      .min(1)
      .max(TENANT_SETTINGS_FIELDS.length),
    revision: z.number().int().min(1),
  }),
});

/** Tenant status transitions outside install/uninstall (S03 design §5.1). */
export const TenantStatusChanged = defineEvent({
  type: 'TenantStatusChanged',
  schemaVersion: 1,
  producer: 'S03',
  data: z.strictObject({
    from: z.enum(TENANT_STATUSES),
    to: z.enum(TENANT_STATUSES),
    reasonKey: z.string().max(128).regex(REASON_KEY_PATTERN),
  }),
});

export const TENANCY_EVENTS = [
  TenantInstalled,
  TenantUpgraded,
  TenantUninstalled,
  TenantSettingsChanged,
  TenantStatusChanged,
] as const;
