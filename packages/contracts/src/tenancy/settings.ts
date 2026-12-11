import { z } from 'zod';
import { ENVIRONMENTS } from '../context.js';
import type { AtlassianOperationClass } from '../iam/principal-policy.js';
import { zId, zInstant, zKey, zSafeText } from '../validation/index.js';
import { ATLASSIAN_ACCOUNT_ID_PATTERN } from './status.js';

/** BCP 47 tags the UI ships (S03-DR-013); the list only grows. */
export const SUPPORTED_LOCALES = ['en'] as const;
export type SupportedLocale = (typeof SUPPORTED_LOCALES)[number];

export const DATE_FORMATS = ['ISO_8601', 'DMY', 'MDY', 'LOCALE_DEFAULT'] as const;
export type DateFormat = (typeof DATE_FORMATS)[number];

export const TIME_FORMATS = ['H24', 'H12'] as const;
export type TimeFormat = (typeof TIME_FORMATS)[number];

export const ORG_NAME_MAX_LENGTH = 120;
export const MAX_APP_CONTEXT_GRANTS = 100;
export const MAX_DEMO_NAMESPACES = 10;
export const UNINSTALL_GRACE_DAYS = { default: 30, min: 7, max: 365 } as const;

export const zAtlassianAccountId = z.string().max(128).regex(ATLASSIAN_ACCOUNT_ID_PATTERN);

/** IANA names in their usual case: `UTC`, `Asia/Kolkata`, `America/Argentina/Buenos_Aires`. */
const TIME_ZONE_PATTERN = /^(?:UTC|[A-Z][A-Za-z0-9_+-]*(?:\/[A-Z0-9][A-Za-z0-9_+-]*){0,2})$/;

/** `UTC` or an IANA zone the runtime knows (S03-DR-013). */
export function isIanaTimeZone(zone: string): boolean {
  if (!TIME_ZONE_PATTERN.test(zone)) return false;
  try {
    new Intl.DateTimeFormat('en', { timeZone: zone });
    return true;
  } catch {
    return false;
  }
}

export const zTimeZone = z.string().max(64).refine(isIanaTimeZone, 'Expected an IANA time zone');

/** Trimmed, 1–120 characters, no control characters (S03-DR-013). */
export const zOrgName = z
  .string()
  .max(ORG_NAME_MAX_LENGTH * 4)
  .transform((value) => value.trim())
  .pipe(zSafeText(ORG_NAME_MAX_LENGTH, { min: 1 }));

/** `updateTenantSettings` patch: at least one presentation setting (S03 design §4.5). */
export const TenantSettingsPatch = z
  .strictObject({
    orgName: zOrgName.optional(),
    timezone: zTimeZone.optional(),
    defaultLanguage: z.enum(SUPPORTED_LOCALES).optional(),
    dateFormat: z.enum(DATE_FORMATS).optional(),
    timeFormat: z.enum(TIME_FORMATS).optional(),
    weekStart: z.number().int().min(1).max(7).optional(),
  })
  .refine((patch) => Object.keys(patch).length > 0, {
    error: 'Change at least one setting',
    // Only for otherwise valid patches; an unknown key is the clearer error.
    when: (payload) => payload.issues.length === 0,
  });
export type TenantSettingsPatch = z.output<typeof TenantSettingsPatch>;

/** The whitelisted, typed per-environment settings (S03-DR-018). */
export const EnvironmentOverrides = z.strictObject({
  notificationsEnabled: z.boolean().optional(),
  jiraIssueCreationEnabled: z.boolean().optional(),
  externalAdaptersEnabled: z.boolean().optional(),
  bannerText: zSafeText(140).optional(),
});
export type EnvironmentOverrides = z.output<typeof EnvironmentOverrides>;
export type EnvOverrideKey = keyof EnvironmentOverrides;
export type EnvOverrideValue<K extends EnvOverrideKey> = EnvironmentOverrides[K];

/** Demo data namespaces (S03-DR-019, S00 data origin). */
export const DEMO_NAMESPACE_PATTERN = /^demo:[a-z0-9-]{1,40}$/;
export const zDemoNamespace = z.string().max(45).regex(DEMO_NAMESPACE_PATTERN);

export const DemoDataOptions = z.strictObject({
  enabled: z.boolean(),
  namespacesAllowed: z
    .array(zDemoNamespace)
    .max(MAX_DEMO_NAMESPACES)
    .refine((names) => new Set(names).size === names.length, 'Namespaces must be unique'),
});
export type DemoDataOptions = z.output<typeof DemoDataOptions>;

/** Demo data is on by default outside production (S03-DR-019). */
export const defaultDemoDataEnabled = (environment: (typeof ENVIRONMENTS)[number]): boolean =>
  environment !== 'production';

/** Read by the SoD rule `AUTHOR_SELF_PUBLISH` (S03 design §3.3). */
export const PublicationPolicy = z.strictObject({
  requireIndependentReview: z.boolean(),
  minIndependentApprovals: z.number().int().min(1).max(3),
});
export type PublicationPolicy = z.output<typeof PublicationPolicy>;

export const DEFAULT_PUBLICATION_POLICY: PublicationPolicy = Object.freeze({
  requireIndependentReview: true,
  minIndependentApprovals: 1,
});

/** Operation classes an app-context grant can authorize (D-11, S03-DR-021). */
export const APP_CONTEXT_GRANT_CLASSES = [
  'CONTEXT_REFRESH_BACKGROUND',
  'JIRA_ISSUE_CREATE_LINK',
] as const satisfies readonly AtlassianOperationClass[];
export type AppContextGrantClass = (typeof APP_CONTEXT_GRANT_CLASSES)[number];

const zJiraNumericId = z
  .string()
  .max(18)
  .regex(/^[1-9][0-9]{0,17}$/);

export const AppContextScope = z.discriminatedUnion('kind', [
  z.strictObject({ kind: z.literal('CONTEXT_REGISTER'), registerKey: zKey }),
  z.strictObject({
    kind: z.literal('JIRA_PROJECT_ISSUE_TYPE'),
    projectId: zJiraNumericId,
    issueTypeId: zJiraNumericId,
  }),
]);
export type AppContextScope = z.output<typeof AppContextScope>;

/** ULID without a prefix: grants live inside `tenant_settings`, not in their own table. */
export const zAppContextGrantId = z
  .string()
  .length(26)
  .regex(/^[0-9A-HJKMNP-TV-Z]{26}$/);

export const AppContextGrant = z.strictObject({
  grantId: zAppContextGrantId,
  operationClass: z.enum(APP_CONTEXT_GRANT_CLASSES),
  scope: AppContextScope,
  approvedBy: zAtlassianAccountId,
  approvedAt: zInstant,
  expiresAt: zInstant.optional(),
});
export type AppContextGrant = z.output<typeof AppContextGrant>;

const presentation = {
  /** Empty until an administrator names the organization. */
  orgName: z.string().max(ORG_NAME_MAX_LENGTH),
  timezone: zTimeZone,
  defaultLanguage: z.enum(SUPPORTED_LOCALES),
  dateFormat: z.enum(DATE_FORMATS),
  timeFormat: z.enum(TIME_FORMATS),
  /** From the FIT; read-only (S03-DR-018). */
  environment: z.enum(ENVIRONMENTS),
  demoDataEnabled: z.boolean(),
  /**
   * Set by `getTenantSettings` only: `true` while the tenant is active and no user administers
   * it, so an Atlassian site or Jira administrator may `claimTenantAdministration` (S03 design
   * §5.9, S03-DR-028). Shown to every caller; it names nobody.
   */
  administrationClaimable: z.boolean().optional(),
};

/** What every active principal of the tenant may read (S03-DR-016). */
export const TenantSettingsPresentation = z.strictObject({
  view: z.literal('PRESENTATION'),
  ...presentation,
});
export type TenantSettingsPresentation = z.output<typeof TenantSettingsPresentation>;

/** The full document, for holders of `tenant.settings.manage` or `tenant.admin`. */
export const TenantSettingsFull = z.strictObject({
  view: z.literal('FULL'),
  /**
   * The `tenant_settings` aggregate's ID, the tenant's: `updateTenantSettings` names it with
   * `revision` in `expected`. Always set by the server.
   */
  tenantId: zId('tnt').optional(),
  ...presentation,
  weekStart: z.number().int().min(1).max(7),
  aiAssistanceEnabled: z.boolean(),
  demoNamespacesAllowed: z.array(zDemoNamespace).max(MAX_DEMO_NAMESPACES),
  appContextGrants: z.array(AppContextGrant).max(MAX_APP_CONTEXT_GRANTS),
  environmentOverrides: EnvironmentOverrides,
  publicationPolicy: PublicationPolicy,
  uninstallGraceDays: z.number().int().min(UNINSTALL_GRACE_DAYS.min).max(UNINSTALL_GRACE_DAYS.max),
  revision: z.number().int().min(1),
});
export type TenantSettingsFull = z.output<typeof TenantSettingsFull>;

/** `getTenantSettings` result: the subset or the full document, by the caller's permissions. */
export const TenantSettingsView = z.discriminatedUnion('view', [
  TenantSettingsPresentation,
  TenantSettingsFull,
]);
export type TenantSettingsView = z.output<typeof TenantSettingsView>;
