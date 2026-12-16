import type { DataOrigin, FactSchemaOrigin } from '@procedureos/contracts';
import type { ColumnType } from 'kysely';

/**
 * Kysely types for the context tables (migration 0018, S05 design §3.2–3.3). `jsonb` columns are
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

export type ContextTables = {
  fact_schemas: FactSchemasTable;
  context_contracts: ContextContractsTable;
};
