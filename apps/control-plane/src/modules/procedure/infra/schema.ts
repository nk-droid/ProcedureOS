import type { ColumnType, Generated } from 'kysely';

/**
 * Kysely types for the tables the procedure module reads and writes (migrations 0020, 0021).
 * `bigint` columns arrive as strings from node-postgres; `jsonb` columns are written as JSON text.
 */
type JsonColumn<T> = ColumnType<T, string, string>;
type Timestamp = ColumnType<Date, Date | string, Date | string>;
type CreatedAt = ColumnType<Date, Date | string | undefined, never>;

export type ProceduresTable = {
  id: string;
  tenant_id: string;
  key: string;
  name: string;
  description: string | null;
  domain: string | null;
  process_area: string | null;
  department: string | null;
  criticality: Generated<'LOW' | 'STANDARD' | 'HIGH' | 'CRITICAL'>;
  owner_account_id: string;
  status: Generated<'ACTIVE' | 'ARCHIVED'>;
  template_ref: string | null;
  policy_overrides: JsonColumn<Record<string, unknown>>;
  latest_published_version_id: string | null;
  latest_published_semver: string | null;
  created_by: string;
  created_at: CreatedAt;
  updated_at: Timestamp;
  revision: Generated<string>;
};

/** Only the columns the catalog touches: archiving abandons open drafts. */
export type ProcedureDraftsTable = {
  id: string;
  tenant_id: string;
  procedure_id: string;
  status: 'OPEN' | 'LOCKED_IN_REVIEW' | 'CLOSED_PUBLISHED' | 'ABANDONED';
  updated_at: Timestamp;
  revision: ColumnType<string, never, number | string>;
};

/** Only the columns the catalog reads: archiving needs the versions that still govern. */
export type ProcedureVersionsTable = {
  id: string;
  tenant_id: string;
  procedure_id: string;
  state: string;
};

export type ProcedureTables = {
  procedures: ProceduresTable;
  procedure_drafts: ProcedureDraftsTable;
  procedure_versions: ProcedureVersionsTable;
};
