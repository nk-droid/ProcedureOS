import type { ColumnType } from 'kysely';
import type {
  AppContextGrant,
  DateFormat,
  EnvironmentOverrides,
  InstallationStatus,
  PublicationPolicy,
  SupportedLocale,
  TenantStatus,
  TimeFormat,
} from '@procedureos/contracts';

/** Kysely types for the tenancy tables the module writes as `pos_app` (migration 0005). */
export type TenantsTable = {
  id: ColumnType<string, never, never>;
  status: ColumnType<TenantStatus, never, TenantStatus>;
  revision: ColumnType<string, never, number | string>;
  updated_at: ColumnType<Date, never, Date | string>;
};

export type TenantInstallationsTable = {
  id: ColumnType<string, never, never>;
  tenant_id: ColumnType<string, never, never>;
  status: ColumnType<InstallationStatus, never, InstallationStatus>;
  last_seen_at: ColumnType<Date | null, never, Date | string>;
};

/** Values as the CHECK constraints admit them; JSON columns are written by validated commands. */
export type TenantSettingsTable = {
  tenant_id: ColumnType<string, string, never>;
  org_name: ColumnType<string, never, string>;
  timezone: ColumnType<string, never, string>;
  default_language: ColumnType<SupportedLocale, never, SupportedLocale>;
  date_format: ColumnType<DateFormat, never, DateFormat>;
  time_format: ColumnType<TimeFormat, never, TimeFormat>;
  week_start: ColumnType<number, never, number>;
  demo_data_enabled: ColumnType<boolean, boolean, boolean>;
  demo_namespaces_allowed: ColumnType<string[], never, never>;
  ai_assistance_enabled: ColumnType<boolean, never, never>;
  app_context_grants: ColumnType<AppContextGrant[], never, never>;
  environment_overrides: ColumnType<EnvironmentOverrides, never, never>;
  publication_policy: ColumnType<PublicationPolicy, never, never>;
  uninstall_grace_days: ColumnType<number, never, never>;
  updated_at: ColumnType<Date, never, Date | string>;
  revision: ColumnType<string, never, number | string>;
};

export type TenancyTables = {
  tenants: TenantsTable;
  tenant_installations: TenantInstallationsTable;
  tenant_settings: TenantSettingsTable;
};
