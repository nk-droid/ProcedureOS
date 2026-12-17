import type {
  AccessContext,
  CheckpointKind,
  ContextFreshnessState,
  ContextObjectType,
  ContextRelationshipType,
  ContextSourceSystem,
  CoverageState,
  DataOrigin,
  FactState,
  FieldValueState,
  NativeRelationshipSource,
  PrincipalType,
  ProvenanceClass,
  QueryMethod,
  SnapshotPurpose,
  VerificationStatus,
} from '@procedureos/contracts';
import type { ColumnType } from 'kysely';

/**
 * Kysely types for the context store (migration 0023, S05 design §3.5 – 3.11). `jsonb` columns are
 * written as JSON text and read as `unknown`. Snapshots, sources and facts are insert-only, so
 * every update is `never`; the mutable tables update only the columns pos_app is granted.
 */
type Fixed<T> = ColumnType<T, T, never>;
type FixedDefault<T> = ColumnType<T, T | undefined, never>;
type FixedDate = ColumnType<Date, Date, never>;
type Json = ColumnType<unknown, string, never>;
type JsonDefault = ColumnType<unknown, string | undefined, never>;
type Mutable<T> = ColumnType<T, T | undefined, T>;
type MutableDate = ColumnType<Date, Date, Date>;
type MutableNullableDate = ColumnType<Date | null, Date | null | undefined, Date | null>;

export type ContextObjectsTable = {
  id: Fixed<string>;
  tenant_id: Fixed<string>;
  canonical_key: Fixed<string>;
  source_system: Fixed<ContextSourceSystem>;
  object_type: Fixed<ContextObjectType>;
  source_object_id: Fixed<string>;
  display_key: Mutable<string | null>;
  canonical_url: Mutable<string | null>;
  title: Mutable<string | null>;
  title_expires_at: MutableNullableDate;
  source_version: Mutable<string | null>;
  verification_status: Mutable<VerificationStatus>;
  last_access_context: Mutable<AccessContext>;
  last_retrieved_at: MutableDate;
  freshness_state: Mutable<ContextFreshnessState>;
  stale_reason: Mutable<string | null>;
  stale_since: MutableNullableDate;
  last_stale_event_id: Mutable<string | null>;
  data_origin: FixedDefault<DataOrigin>;
  namespace: FixedDefault<string | null>;
  created_at: FixedDate;
  updated_at: MutableDate;
};

export type ContextEdgesTable = {
  id: Fixed<string>;
  tenant_id: Fixed<string>;
  from_object_id: Fixed<string>;
  to_object_id: Fixed<string>;
  relationship: Fixed<ContextRelationshipType>;
  native_type: FixedDefault<string | null>;
  native_source: Fixed<NativeRelationshipSource>;
  relmap_version: Fixed<string>;
  verification_status: Mutable<VerificationStatus>;
  discovered_via: Fixed<QueryMethod>;
  discovery_snapshot_id: Mutable<string | null>;
  first_seen_at: FixedDate;
  last_seen_at: MutableDate;
  data_origin: FixedDefault<DataOrigin>;
};

export type ContextSnapshotsTable = {
  id: Fixed<string>;
  tenant_id: Fixed<string>;
  purpose: Fixed<SnapshotPurpose>;
  checkpoint: FixedDefault<CheckpointKind | null>;
  run_id: FixedDefault<string | null>;
  contract_id: FixedDefault<string | null>;
  contract_hash: FixedDefault<string | null>;
  scope_kind: FixedDefault<'QUALIFICATION_SCOPE' | 'GENERIC' | null>;
  scope_ref: ColumnType<unknown, string | null | undefined, never>;
  scope_hash: FixedDefault<string | null>;
  scope_resolution: ColumnType<unknown, string | null | undefined, never>;
  access_context: Fixed<AccessContext>;
  principal_kind: Fixed<PrincipalType>;
  principal_ref: Fixed<string>;
  evaluation_time: FixedDate;
  checked_at: FixedDate;
  fresh_until: ColumnType<Date | null, Date | null | undefined, never>;
  state: Fixed<FactState>;
  state_reasons: FixedDefault<string[]>;
  policy: Json;
  applied_defaults: JsonDefault;
  versions: Json;
  discovery_summary: Json;
  consistency: Json;
  previous_snapshot_id: FixedDefault<string | null>;
  changed_fields: FixedDefault<string[]>;
  reused_from_snapshot_id: FixedDefault<string | null>;
  discovery_snapshot_ids: FixedDefault<string[]>;
  live: Fixed<boolean>;
  sandbox: FixedDefault<boolean>;
  data_origin: FixedDefault<DataOrigin>;
  namespace: FixedDefault<string | null>;
  snapshot_hash: Fixed<string>;
  correlation_id: Fixed<string>;
  created_at: FixedDate;
};

export type ContextSnapshotSourcesTable = {
  tenant_id: Fixed<string>;
  snapshot_id: Fixed<string>;
  source_key: Fixed<string>;
  role: Fixed<'REQUIRED' | 'OPTIONAL' | 'DISCOVERY'>;
  adapter_ref: Fixed<string>;
  adapter_kind: Fixed<'DISCOVERY' | 'AUTHORITATIVE'>;
  coverage: Fixed<CoverageState>;
  reasons: FixedDefault<string[]>;
  declared_scope: Json;
  access_context: Fixed<AccessContext>;
  principal_ref: Fixed<string>;
  call_path: FixedDefault<string | null>;
  upstream_query_id: FixedDefault<string | null>;
  checked_at: FixedDate;
  max_age_seconds: FixedDefault<number | null>;
  fresh_until: ColumnType<Date | null, Date | null | undefined, never>;
  duration_ms: Fixed<number>;
  pages_fetched: FixedDefault<number>;
  records_returned: FixedDefault<number>;
  candidate_count: FixedDefault<number | null>;
  truncated: FixedDefault<boolean>;
  truncation_reason: FixedDefault<string | null>;
  unsupported_fields: FixedDefault<string[]>;
  missing_scopes: FixedDefault<string[]>;
  query_fingerprint: FixedDefault<string | null>;
  outcome: Fixed<string>;
  observed_objects: JsonDefault;
  observed_object_keys: FixedDefault<string[]>;
  default_applied: FixedDefault<boolean>;
  live: Fixed<boolean>;
};

export type ContextFactsTable = {
  id: Fixed<string>;
  tenant_id: Fixed<string>;
  snapshot_id: Fixed<string>;
  fact_name: Fixed<string>;
  schema_ref: Fixed<string>;
  field_name: Fixed<string>;
  required: Fixed<boolean>;
  value: ColumnType<unknown, string | null, never>;
  value_state: Fixed<FieldValueState>;
  reasons: FixedDefault<string[]>;
  provenance_class: Fixed<ProvenanceClass>;
  query_methods: FixedDefault<QueryMethod[]>;
  discovery_methods: FixedDefault<QueryMethod[]>;
  verification_status: Fixed<VerificationStatus>;
  graph_attributed: FixedDefault<boolean>;
  source_refs: JsonDefault;
  inclusion: JsonDefault;
  created_at: FixedDate;
};

export type ContextRefreshJobsTable = {
  id: Fixed<string>;
  tenant_id: Fixed<string>;
  job_key: Fixed<string>;
  run_id: Fixed<string>;
  contract_id: Fixed<string>;
  scope_ref: Json;
  scope_hash: Fixed<string>;
  trigger: Fixed<string>;
  status: Mutable<string>;
  principal_mode: Fixed<'BACKGROUND_APP' | 'NONE'>;
  source_keys: Mutable<string[]>;
  skipped_source_keys: Mutable<string[]>;
  source_event_id: FixedDefault<string | null>;
  attempts: Mutable<number>;
  max_attempts: FixedDefault<number>;
  next_attempt_at: MutableNullableDate;
  last_error_code: Mutable<string | null>;
  result_snapshot_id: Mutable<string | null>;
  changed_fields: Mutable<string[]>;
  superseded_by_id: Mutable<string | null>;
  requested_by: Fixed<string>;
  data_origin: FixedDefault<DataOrigin>;
  namespace: FixedDefault<string | null>;
  created_at: FixedDate;
  updated_at: MutableDate;
  finished_at: MutableNullableDate;
};

export type GraphQueryRegistryTable = {
  tenant_id: Fixed<string>;
  query_key: Fixed<string>;
  query_version: Fixed<string>;
  query_ref: Fixed<string>;
  query_kind: Fixed<'CURATED' | 'PERSISTED'>;
  upstream_query_id: Fixed<string>;
  description_key: Fixed<string>;
  object_scopes: Fixed<string[]>;
  manifest_scopes: Fixed<string[]>;
  variables_schema: Json;
  output_mapping: Json;
  max_results: Fixed<number>;
  call_paths: Fixed<string[]>;
  status: Mutable<'DECLARED' | 'VERIFIED' | 'DEGRADED' | 'DISABLED'>;
  consecutive_failures: Mutable<number>;
  last_verified_at: MutableNullableDate;
  last_verified_by: Mutable<string | null>;
  last_failure_code: Mutable<string | null>;
  last_failure_at: MutableNullableDate;
  data_origin: FixedDefault<DataOrigin>;
  created_at: FixedDate;
  updated_at: MutableDate;
};

/** Migration 0030: one row per tenant and register (T05-016 thin). */
export type ContextRegisterAttestationsTable = {
  tenant_id: Fixed<string>;
  register_key: Fixed<string>;
  project_ids: Mutable<string[]>;
  attested_by: Mutable<string>;
  attested_at: MutableDate;
  verified_via_api: Mutable<boolean>;
  revision: Mutable<number>;
  created_at: FixedDefault<Date>;
  updated_at: MutableDate;
};

export type ContextStoreTables = {
  context_objects: ContextObjectsTable;
  context_edges: ContextEdgesTable;
  context_snapshots: ContextSnapshotsTable;
  context_snapshot_sources: ContextSnapshotSourcesTable;
  context_facts: ContextFactsTable;
  context_refresh_jobs: ContextRefreshJobsTable;
  graph_query_registry: GraphQueryRegistryTable;
  context_register_attestations: ContextRegisterAttestationsTable;
};
