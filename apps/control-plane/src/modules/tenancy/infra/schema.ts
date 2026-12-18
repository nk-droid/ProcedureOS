import type { ColumnType } from 'kysely';
import type {
  AppContextGrant,
  AtlassianProduct,
  DateFormat,
  Environment,
  EnvironmentOverrides,
  InstallationStatus,
  PublicationPolicy,
  SupportedLocale,
  TenantStatus,
  TimeFormat,
} from '@procedureos/contracts';

/**
 * Kysely types for the tenancy tables the module reads and writes as `pos_app` (migration 0005);
 * columns it only reads are `never` on insert and update.
 */
export type TenantsTable = {
  id: ColumnType<string, never, never>;
  cloud_id: ColumnType<string, never, never>;
  environment: ColumnType<Environment, never, never>;
  status: ColumnType<TenantStatus, never, TenantStatus>;
  site_url: ColumnType<string | null, never, never>;
  data_region: ColumnType<string, never, never>;
  /** `bigint`, read as text. */
  current_policy_version_no: ColumnType<string, never, never>;
  revision: ColumnType<string, never, number | string>;
  updated_at: ColumnType<Date, never, Date | string>;
  /** `LIVE` or `SAMPLE` (migration 0032). */
  kind: ColumnType<'LIVE' | 'SAMPLE', never, never>;
  sample_of_tenant_id: ColumnType<string | null, never, never>;
  status_reason: ColumnType<string | null, never, string | null>;
  superseded_by_tenant_id: ColumnType<string | null, never, string | null>;
};

export type TenantInstallationsTable = {
  id: ColumnType<string, never, never>;
  tenant_id: ColumnType<string, never, never>;
  product: ColumnType<AtlassianProduct, never, never>;
  app_version: ColumnType<string | null, never, never>;
  status: ColumnType<InstallationStatus, never, InstallationStatus>;
  installed_at: ColumnType<Date | null, never, never>;
  last_seen_at: ColumnType<Date | null, never, Date | string>;
  created_at: ColumnType<Date, never, never>;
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
