import type { ColumnType, Generated } from 'kysely';
import type {
  DraftingFallbackReason,
  DraftingKind,
  DraftingMode,
  DraftingRunStatus,
  DraftingStage,
} from '@procedureos/contracts';

/** Kysely types for the drafter's tables (migration 0031). `jsonb` is written as JSON text. */
type JsonColumn<T> = ColumnType<T, string | undefined, string>;
type NullableJson<T> = ColumnType<T | null, string | null | undefined, string | null>;
type Timestamp = ColumnType<Date, Date | string | undefined, Date | string>;
type NullableTimestamp = ColumnType<
  Date | null,
  Date | string | null | undefined,
  Date | string | null
>;
type CreatedAt = ColumnType<Date, Date | string | undefined, never>;
type Fixed<T> = ColumnType<T, T, never>;

export type ExtractionRunsTable = {
  id: Fixed<string>;
  tenant_id: Fixed<string>;
  source_id: Fixed<string>;
  snapshot_id: Fixed<string>;
  base_snapshot_id: ColumnType<string | null, string | null | undefined, never>;
  procedure_id: Fixed<string>;
  base_version_id: ColumnType<string | null, string | null | undefined, never>;
  requested_mode: Fixed<DraftingMode>;
  mode: DraftingMode;
  kind: Fixed<DraftingKind>;
  status: DraftingRunStatus;
  stage: DraftingStage;
  fallback_reason: DraftingFallbackReason | null;
  passes: JsonColumn<unknown[]>;
  coverage: JsonColumn<Record<string, unknown>>;
  review_items: JsonColumn<unknown[]>;
  diagnostics: JsonColumn<Record<string, unknown>>;
  counts: JsonColumn<Record<string, unknown>>;
  provider: NullableJson<Record<string, unknown>>;
  prompt_hashes: JsonColumn<Record<string, unknown>>;
  input_digest: string | null;
  draft_id: string | null;
  error: NullableJson<Record<string, unknown>>;
  latency_ms: number | null;
  requested_by: Fixed<string>;
  correlation_id: Fixed<string>;
  data_origin: Generated<string>;
  namespace: string | null;
  revision: Generated<number>;
  created_at: CreatedAt;
  updated_at: Timestamp;
  started_at: NullableTimestamp;
  completed_at: NullableTimestamp;
};

export type ExtractionAiUsageTable = {
  tenant_id: Fixed<string>;
  usage_date: Fixed<string>;
  calls: number;
  updated_at: Timestamp;
};

export type ExtractionTables = {
  extraction_runs: ExtractionRunsTable;
  extraction_ai_usage: ExtractionAiUsageTable;
};
