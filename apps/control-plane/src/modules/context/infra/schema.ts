import type {
  CanonicalKind,
  DataOrigin,
  ExternalRefType,
  FactSchemaOrigin,
  MappingConflictStatus,
  MappingExternalSystem,
  MappingMethod,
  MappingSuggester,
  SubjectMappingStatus,
} from '@procedureos/contracts';
import type { ColumnType } from 'kysely';
import type { ContextStoreTables } from './store-schema.js';

/**
 * Kysely types for the context tables (migrations 0018–0019, S05 design §3.2–3.4; the store tables are in `store-schema.ts`). `jsonb` columns are
 * written as JSON text and read as `unknown`; the registry validates what it reads. Insert-only
 * tables type every column's update as `never`.
 */

/** Written on insert, never updated. */
type Fixed<T> = ColumnType<T, T, never>;
/** Written on insert or left to its default, never updated. */
type FixedDefault<T> = ColumnType<T, T | undefined, never>;
type Json = ColumnType<unknown, string, never>;
type JsonDefault = ColumnType<unknown, string | undefined, never>;

export type FactSchemasTable = {
  id: Fixed<string>;
  tenant_id: Fixed<string>;
  schema_ref: Fixed<string>;
  schema_key: Fixed<string>;
  schema_version: Fixed<string>;
  body: Json;
  body_hash: Fixed<string>;
  origin: Fixed<FactSchemaOrigin>;
  provided_by: FixedDefault<string | null>;
  created_by: Fixed<string>;
  created_at: ColumnType<Date, Date, never>;
};

export type ContextContractsTable = {
  id: Fixed<string>;
  tenant_id: Fixed<string>;
  contract_key: Fixed<string>;
  contract_version: Fixed<string>;
  contract_ref: Fixed<string>;
  contract_hash: Fixed<string>;
  body: Json;
  fact_schema_refs: Fixed<string[]>;
  adapter_refs: Fixed<string[]>;
  registered_for: JsonDefault;
  data_origin: Fixed<DataOrigin>;
  namespace: FixedDefault<string | null>;
  created_by: Fixed<string>;
  created_at: ColumnType<Date, Date, never>;
};

/** Updatable by pos_app (column grants, S05-DR-174). */
type Mutable<T> = ColumnType<T, T | undefined, T>;
type FixedDate = ColumnType<Date, Date, never>;

export type SubjectMappingsTable = {
  id: Fixed<string>;
  tenant_id: Fixed<string>;
  lineage_id: Fixed<string>;
  version: Fixed<number>;
  supersedes_id: FixedDefault<string | null>;
  canonical_kind: Fixed<CanonicalKind>;
  canonical_id: Fixed<string>;
  external_system: Fixed<MappingExternalSystem>;
  external_ref_type: Fixed<ExternalRefType>;
  external_field_key: FixedDefault<string | null>;
  external_value: Fixed<string>;
  external_value_norm: Fixed<string>;
  mapping_method: Fixed<MappingMethod>;
  suggested_by: FixedDefault<MappingSuggester | null>;
  /** numeric(4,3): node-postgres returns a string. */
  similarity: ColumnType<string | null, number | null | undefined, never>;
  rationale: FixedDefault<string | null>;
  proposed_by: Fixed<string>;
  proposed_at: FixedDate;
  reviewed_by: FixedDefault<string | null>;
  reviewed_at: ColumnType<Date | null, Date | null | undefined, never>;
  valid_from: FixedDate;
  valid_until: ColumnType<Date | null, Date | null | undefined, Date | null>;
  status: Mutable<SubjectMappingStatus>;
  conflict_status: Mutable<MappingConflictStatus>;
  data_origin: FixedDefault<DataOrigin>;
  namespace: FixedDefault<string | null>;
  created_at: FixedDate;
  updated_at: ColumnType<Date, Date, Date>;
};

/** The tenant row, locked to serialize mapping writers; the row belongs to tenancy. */
export type TenantLockTable = { id: string };

export type ContextTables = {
  tenants: TenantLockTable;
  fact_schemas: FactSchemasTable;
  context_contracts: ContextContractsTable;
  subject_mappings: SubjectMappingsTable;
} & ContextStoreTables;
