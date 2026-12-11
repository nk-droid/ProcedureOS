import type {
  AppContextGrant,
  DateFormat,
  Environment,
  EnvironmentOverrides,
  PublicationPolicy,
  SupportedLocale,
  TenantId,
  TenantSettingsFull,
  TenantSettingsPatch,
  TenantSettingsPresentation,
  TenantSettingsUpdatedAuditPayload,
  TimeFormat,
} from '@procedureos/contracts';

/*
 * Tenant settings (S03 design §3.3; S03-DR-013–016): the stored document, the diff an update
 * records and the two projections `getTenantSettings` answers with. Settings are presentation
 * only (S03-DR-014): nothing here converts a stored value.
 */

/** A `tenant_settings` row. */
export type TenantSettings = {
  readonly orgName: string;
  readonly timezone: string;
  readonly defaultLanguage: SupportedLocale;
  readonly dateFormat: DateFormat;
  readonly timeFormat: TimeFormat;
  readonly weekStart: number;
  readonly demoDataEnabled: boolean;
  readonly demoNamespacesAllowed: readonly string[];
  readonly aiAssistanceEnabled: boolean;
  readonly appContextGrants: readonly AppContextGrant[];
  readonly environmentOverrides: EnvironmentOverrides;
  readonly publicationPolicy: PublicationPolicy;
  readonly uninstallGraceDays: number;
  readonly revision: number;
};

/** The settings `updateTenantSettings` may change. */
export type SettingsPatchField = keyof TenantSettingsPatch;

/** The values an update writes. */
export type SettingsValues = Partial<Pick<TenantSettings, SettingsPatchField>>;

/** Field sensitivity classes of the S22 data catalog (S00 architecture §8.12). */
export type DataClass = 'PUBLIC' | 'INTERNAL' | 'CONFIDENTIAL' | 'RESTRICTED';

/**
 * The class of each setting an update can change. All are INTERNAL: tenant configuration that
 * names no person. The organization name is the tenant's, not a person's (S03-DR-015).
 */
export const SETTING_DATA_CLASSES: Readonly<Record<SettingsPatchField, DataClass>> = {
  orgName: 'INTERNAL',
  timezone: 'INTERNAL',
  defaultLanguage: 'INTERNAL',
  dateFormat: 'INTERNAL',
  timeFormat: 'INTERNAL',
  weekStart: 'INTERNAL',
};

/** In `TENANT_SETTINGS_FIELDS` order, so diffs and events list fields the same way. */
const PATCH_FIELDS = [
  'orgName',
  'timezone',
  'defaultLanguage',
  'dateFormat',
  'timeFormat',
  'weekStart',
] as const satisfies readonly SettingsPatchField[];

/** One setting the patch changes. */
export type SettingChange = {
  readonly field: SettingsPatchField;
  readonly before: string | number;
  readonly after: string | number;
};

/**
 * The settings `patch` changes: those it names with a value other than the stored one. Empty when
 * the patch repeats what is stored, so the update writes nothing.
 */
export function settingsChanges(
  current: TenantSettings,
  patch: TenantSettingsPatch,
): SettingChange[] {
  const changes: SettingChange[] = [];
  for (const field of PATCH_FIELDS) {
    const after = patch[field];
    if (after !== undefined && after !== current[field]) {
      changes.push({ field, before: current[field], after });
    }
  }
  return changes;
}

/** The values to write for `changes`. */
export function changedValues(changes: readonly SettingChange[]): SettingsValues {
  return Object.fromEntries(changes.map((c) => [c.field, c.after]));
}

/** Whether an audit row may hold a field's values: up to INTERNAL (S03-DR-015). */
function auditsValues(dataClass: DataClass): boolean {
  switch (dataClass) {
    case 'PUBLIC':
    case 'INTERNAL':
      return true;
    case 'CONFIDENTIAL':
    case 'RESTRICTED':
      return false;
  }
}

/**
 * The audited field-level diff: before and after for fields whose class allows values in an
 * audit row, the field name alone otherwise.
 */
export function auditedChanges(
  changes: readonly SettingChange[],
  classes: Readonly<Record<SettingsPatchField, DataClass>> = SETTING_DATA_CLASSES,
): TenantSettingsUpdatedAuditPayload['changes'] {
  return changes.map(({ field, before, after }) =>
    auditsValues(classes[field]) ? { field, before, after } : { field },
  );
}

/** What every active principal of the tenant reads (S03-DR-016). */
export function presentationView(
  settings: TenantSettings,
  environment: Environment,
  administrationClaimable?: boolean,
): TenantSettingsPresentation {
  return {
    view: 'PRESENTATION',
    orgName: settings.orgName,
    timezone: settings.timezone,
    defaultLanguage: settings.defaultLanguage,
    dateFormat: settings.dateFormat,
    timeFormat: settings.timeFormat,
    environment,
    demoDataEnabled: settings.demoDataEnabled,
    ...(administrationClaimable === undefined ? {} : { administrationClaimable }),
  };
}

/** The full document, for holders of `tenant.settings.manage` (S03-DR-016). */
export function fullView(
  settings: TenantSettings,
  tenantId: TenantId,
  environment: Environment,
  administrationClaimable?: boolean,
): TenantSettingsFull {
  return {
    ...presentationView(settings, environment, administrationClaimable),
    view: 'FULL',
    tenantId,
    weekStart: settings.weekStart,
    aiAssistanceEnabled: settings.aiAssistanceEnabled,
    demoNamespacesAllowed: [...settings.demoNamespacesAllowed],
    appContextGrants: [...settings.appContextGrants],
    environmentOverrides: settings.environmentOverrides,
    publicationPolicy: settings.publicationPolicy,
    uninstallGraceDays: settings.uninstallGraceDays,
    revision: settings.revision,
  };
}
