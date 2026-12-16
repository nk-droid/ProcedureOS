import type {
  AccessContext,
  ClauseDiffKind,
  ClauseStructureKind,
  DataOrigin,
  OperativeHint,
  SnapshotStorageMode,
  SourceBodyFormat,
  SourceCheckVia,
  SourceStatus,
  SourceSyncFailureReason,
  SourceSyncStatus,
  SourceType,
  TextChange,
} from '@procedureos/contracts';
import type { ColumnType } from 'kysely';

/**
 * Kysely types for the source tables (migration 0017, S04 design §3.1–3.3, §3.5). `bigint` and
 * `numeric` columns arrive as strings from node-postgres; `jsonb` columns are written as JSON text
 * and read as `unknown`. Columns pos_app may not update (column grants, and every column of the
 * insert-only snapshot and clause tables) have update type `never`.
 */

/** Written on insert, never updated. */
type Fixed<T> = ColumnType<T, T, never>;
/** Written on insert or left to its default, never updated. */
type FixedDefault<T> = ColumnType<T, T | undefined, never>;
/** Nullable, written on insert or left NULL, never updated. */
type FixedNullable<T> = ColumnType<T | null, T | null | undefined, never>;
/** Written on insert or left to its default, and updatable. */
type Defaulted<T> = ColumnType<T, T | undefined, T>;
/** Nullable, written on insert or left NULL, and updatable. */
type Nullable<T> = ColumnType<T | null, T | null | undefined, T | null>;
type Timestamp = ColumnType<Date, Date | string, Date | string>;
type NullableTimestamp = ColumnType<
  Date | null,
  Date | string | null | undefined,
  Date | string | null
>;
type FixedTimestamp = ColumnType<Date, Date | string, never>;
type FixedNullableTimestamp = ColumnType<Date | null, Date | string | null | undefined, never>;
type CreatedAt = ColumnType<Date, Date | string | undefined, never>;
type Revision = ColumnType<string, number | string | undefined, number | string>;
type FixedJson = ColumnType<unknown, string, never>;
type FixedDefaultJson = ColumnType<unknown, string | undefined, never>;
type FixedNullableJson = ColumnType<unknown, string | null | undefined, never>;

export type DuplicateStatus = 'CANONICAL' | 'DUPLICATE' | 'NEAR_DUPLICATE';

export type SourcesTable = {
  id: Fixed<string>;
  tenant_id: Fixed<string>;
  source_type: Fixed<SourceType>;
  external_id: Fixed<string>;
  connector_key: FixedNullable<string>;
  confluence_space_id: Nullable<string>;
  confluence_space_key: Nullable<string>;
  /** CONFIDENTIAL. */
  url: Nullable<string>;
  /** CONFIDENTIAL. */
  title: Nullable<string>;
  status: Defaulted<SourceStatus>;
  current_snapshot_id: Nullable<string>;
  latest_imported_version: Nullable<number>;
  clause_id_pattern: Nullable<string>;
  duplicate_status: Nullable<DuplicateStatus>;
  duplicate_of_source_id: Nullable<string>;
  data_origin: Fixed<DataOrigin>;
  namespace: FixedNullable<string>;
  created_by_account_id: Fixed<string>;
  created_at: CreatedAt;
  updated_at: ColumnType<Date, Date | string | undefined, Date | string>;
  revision: Revision;
};

export type SourceSnapshotsTable = {
  id: Fixed<string>;
  tenant_id: Fixed<string>;
  source_id: Fixed<string>;
  source_version: Fixed<number>;
  edited_at: FixedNullableTimestamp;
  edited_by_account_id: FixedNullable<string>;
  page_created_at: FixedNullableTimestamp;
  page_created_by_account_id: FixedNullable<string>;
  /** CONFIDENTIAL. */
  title: FixedNullable<string>;
  space_key: FixedNullable<string>;
  /** CONFIDENTIAL. */
  url: FixedNullable<string>;
  retrieved_at: FixedTimestamp;
  retrieved_by_account_id: Fixed<string>;
  access_context: FixedDefault<AccessContext>;
  body_format: Fixed<SourceBodyFormat>;
  storage_mode: Fixed<SnapshotStorageMode>;
  raw_object_key: FixedNullable<string>;
  raw_hash: Fixed<string>;
  normalized_object_key: FixedNullable<string>;
  content_hash: Fixed<string>;
  normalizer_version: Fixed<string>;
  segmenter_version: Fixed<string>;
  matcher_version: Fixed<string>;
  predecessor_snapshot_id: FixedNullable<string>;
  renormalized_from_snapshot_id: FixedNullable<string>;
  size_bytes: Fixed<number>;
  block_count: Fixed<number>;
  clause_count: Fixed<number>;
  /** `SnapshotWarning[]`. */
  warnings: FixedDefaultJson;
  minhash_signature: FixedNullable<Buffer>;
  data_origin: Fixed<DataOrigin>;
  namespace: FixedNullable<string>;
  created_at: CreatedAt;
};

export type SourceClausesTable = {
  id: Fixed<string>;
  tenant_id: Fixed<string>;
  snapshot_id: Fixed<string>;
  source_id: Fixed<string>;
  seq: Fixed<number>;
  anchor: Fixed<string>;
  lineage_key: Fixed<string>;
  explicit_clause_id: FixedNullable<string>;
  /** CONFIDENTIAL. */
  heading_path: Fixed<string[]>;
  ordinal: Fixed<number>;
  structure_kind: Fixed<ClauseStructureKind>;
  block_ids: Fixed<string[]>;
  /** `ClauseSpan[]`. */
  spans: FixedJson;
  coordinates: FixedNullableJson;
  /** Verbatim clause text; NULL in REFERENCE_ONLY mode or once purged. */
  text: FixedNullable<string>;
  text_length: Fixed<number>;
  content_hash: Fixed<string>;
  loose_hash: Fixed<string>;
  operative_hint: Fixed<OperativeHint>;
  predecessor_clause_id: FixedNullable<string>;
  match_kind: FixedNullable<Exclude<ClauseDiffKind, 'REMOVED'>>;
  /** numeric(4,3), read as a string. */
  match_similarity: ColumnType<string | null, number | string | null | undefined, never>;
  text_change: FixedNullable<TextChange>;
  created_at: CreatedAt;
};

export type SourceSyncStateTable = {
  source_id: Fixed<string>;
  tenant_id: Fixed<string>;
  status: Defaulted<SourceSyncStatus>;
  latest_known_version: ColumnType<number, number, number>;
  latest_known_edited_at: NullableTimestamp;
  latest_known_detected_at: NullableTimestamp;
  latest_known_observed_via: Nullable<SourceCheckVia>;
  last_check_at: NullableTimestamp;
  last_check_via: Nullable<SourceCheckVia>;
  last_successful_check_at: NullableTimestamp;
  last_event_received_at: NullableTimestamp;
  last_event_version: Nullable<number>;
  next_check_at: Timestamp;
  check_interval_seconds: Defaulted<number>;
  consecutive_failures: Defaulted<number>;
  last_failure_reason: Nullable<SourceSyncFailureReason>;
  last_failure_at: NullableTimestamp;
  updated_at: ColumnType<Date, Date | string | undefined, Date | string>;
  revision: Revision;
};

/** Migration 0022: blob bytes behind the module's ObjectStore port (insert-only). */
export type SourceBlobsTable = {
  tenant_id: Fixed<string>;
  object_key: Fixed<string>;
  content_type: Fixed<string>;
  size_bytes: Fixed<number>;
  bytes: ColumnType<Buffer, Uint8Array, never>;
  created_at: CreatedAt;
};

export type SourceDatabase = {
  sources: SourcesTable;
  source_snapshots: SourceSnapshotsTable;
  source_clauses: SourceClausesTable;
  source_sync_state: SourceSyncStateTable;
  source_blobs: SourceBlobsTable;
};
