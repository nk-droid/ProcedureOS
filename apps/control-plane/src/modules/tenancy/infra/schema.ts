import type { ColumnType } from 'kysely';
import type { InstallationStatus, TenantStatus } from '@procedureos/contracts';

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

export type TenantSettingsTable = {
  tenant_id: ColumnType<string, string, never>;
  demo_data_enabled: ColumnType<boolean, boolean, boolean>;
};

export type TenancyTables = {
  tenants: TenantsTable;
  tenant_installations: TenantInstallationsTable;
  tenant_settings: TenantSettingsTable;
};
