import type { DataOrigin, IntegrationJobStatus } from '@procedureos/contracts';
import type { ColumnType } from 'kysely';

/**
 * Kysely types for the integration tables (migrations 0009–0012, S15 design §3). `bigint` and
 * `numeric` columns arrive as strings from node-postgres; `jsonb` columns are written as JSON text
 * and read as `unknown`. Columns pos_app may not update (column grants) have update type `never`.
 */

/** Enum values the CHECK constraints allow (S15 design §15, P-15-04). */
export type IntegrationProvider =
  | 'JIRA'
  | 'CONFLUENCE'
  | 'JSM'
  | 'TEAMWORK_GRAPH'
  | 'GRAPH_CONNECTOR'
  | 'REFERENCE_EXTERNAL'
  | 'CUSTOM_SDK';
export type IntegrationConnectionStatus =
  'NOT_CONFIGURED' | 'ACTIVE' | 'DEGRADED' | 'AUTH_FAILED' | 'DISABLED' | 'UNINSTALLED';
/** `AdapterMode` without `OFFLINE_FIXTURE`, which is never persisted (INV-13). */
export type PersistedAdapterMode = 'LIVE' | 'REFERENCE';
export type JobPrincipalMode = 'USER' | 'APP';
export type IssueLinkRole =
  'ORIGIN_REQUEST' | 'WORK_ITEM' | 'RELATED' | 'CAPA_CASE' | 'JSM_REQUEST';
export type IssueLinkState = 'ACTIVE' | 'ISSUE_DELETED' | 'INACCESSIBLE_TO_APP' | 'UNLINKED';
export type IssueStatusCategory = 'TO_DO' | 'IN_PROGRESS' | 'DONE' | 'UNKNOWN';
export type AdapterHealthStatus = 'HEALTHY' | 'DEGRADED' | 'FAILING' | 'UNKNOWN' | 'NOT_APPLICABLE';
export type HealthCheckSource = 'SCHEDULED' | 'MANUAL' | 'PASSIVE' | 'REPORTED';

/** Written on insert, never updated. */
type Fixed<T> = ColumnType<T, T, never>;
/** Written on insert or left to its default, never updated. */
type FixedDefault<T> = ColumnType<T, T | undefined, never>;
/** Written on insert or left to its default, and updatable. */
type Defaulted<T> = ColumnType<T, T | undefined, T>;
type Timestamp = ColumnType<Date, Date | string, Date | string>;
type NullableTimestamp = ColumnType<
  Date | null,
  Date | string | null | undefined,
  Date | string | null
>;
type CreatedAt = ColumnType<Date, Date | string, never>;
type Revision = ColumnType<string, never, number | string>;
type Json = ColumnType<unknown, string, string>;
type DefaultedJson = ColumnType<unknown, string | undefined, string>;
type NullableJson = ColumnType<unknown, string | null | undefined, string | null>;
type FixedJson = ColumnType<unknown, string, never>;
type FixedNullableJson = ColumnType<unknown, string | null | undefined, never>;
type Nullable<T> = ColumnType<T | null, T | null | undefined, T | null>;
type FixedNullable<T> = ColumnType<T | null, T | null | undefined, never>;

export type IntegrationConnectionsTable = {
  id: Fixed<string>;
  tenant_id: Fixed<string>;
  provider: Fixed<IntegrationProvider>;
  adapter_key: Fixed<string>;
  adapter_version: ColumnType<string, string, string>;
  mode: Defaulted<PersistedAdapterMode>;
  status: Defaulted<IntegrationConnectionStatus>;
  config: DefaultedJson;
  config_hash: ColumnType<string, string, string>;
  secret_ref: Nullable<string>;
  capabilities: Json;
  data_origin: FixedDefault<DataOrigin>;
  namespace: FixedNullable<string>;
  created_by: Fixed<string>;
  updated_by: ColumnType<string, string, string>;
  created_at: CreatedAt;
  updated_at: Timestamp;
  revision: Revision;
};

export type IntegrationJobsTable = {
  id: Fixed<string>;
  tenant_id: Fixed<string>;
  connection_id: Fixed<string>;
  adapter_key: Fixed<string>;
  adapter_version: Fixed<string>;
  operation: Fixed<string>;
  idempotency_key: Fixed<string>;
  request_hash: Fixed<string>;
  intent: FixedJson;
  status: Defaulted<IntegrationJobStatus>;
  principal_mode: Fixed<JobPrincipalMode>;
  on_behalf_of: FixedNullable<string>;
  authorizing_command_id: FixedNullable<string>;
  origin_module: Fixed<string>;
  origin_aggregate_type: Fixed<string>;
  origin_aggregate_id: Fixed<string>;
  origin_revision: ColumnType<string | null, number | string | null | undefined, never>;
  decision_ref: FixedNullableJson;
  attempt_count: Defaulted<number>;
  max_attempts: Defaulted<number>;
  next_attempt_at: NullableTimestamp;
  dispatch_lease_until: NullableTimestamp;
  last_attempt_at: NullableTimestamp;
  last_error_code: Nullable<string>;
  last_error_detail: NullableJson;
  reconcile_attempts: Defaulted<number>;
  next_reconcile_at: NullableTimestamp;
  external_operation_id: Nullable<string>;
  receipt: NullableJson;
  dead_letter_item_id: Nullable<string>;
  correlation_id: Fixed<string>;
  causation_id: FixedNullable<string>;
  data_origin: FixedDefault<DataOrigin>;
  namespace: FixedNullable<string>;
  created_at: CreatedAt;
  updated_at: Timestamp;
  revision: Revision;
};

export type ExecutionIssueLinksTable = {
  id: Fixed<string>;
  tenant_id: Fixed<string>;
  run_id: Fixed<string>;
  step_id: FixedNullable<string>;
  obligation_key: FixedNullable<string>;
  link_role: Fixed<IssueLinkRole>;
  jira_issue_id: Fixed<string>;
  jira_issue_key_cached: Nullable<string>;
  jira_project_id: Nullable<string>;
  jira_project_key_cached: Nullable<string>;
  link_state: Defaulted<IssueLinkState>;
  last_known_status_name: Nullable<string>;
  last_known_status_category: Nullable<IssueStatusCategory>;
  source_updated_at: NullableTimestamp;
  last_synced_at: NullableTimestamp;
  consecutive_access_failures: Defaulted<number>;
  created_by_job_id: FixedNullable<string>;
  backlink_job_id: Nullable<string>;
  remote_link_global_id: Nullable<string>;
  created_by: Fixed<string>;
  unlinked_at: NullableTimestamp;
  unlinked_by: Nullable<string>;
  data_origin: FixedDefault<DataOrigin>;
  namespace: FixedNullable<string>;
  created_at: CreatedAt;
  updated_at: Timestamp;
  revision: Revision;
};

export type AdapterHealthTable = {
  tenant_id: Fixed<string>;
  connection_id: Fixed<string>;
  check_key: Fixed<string>;
  adapter_key: Fixed<string>;
  status: Defaulted<AdapterHealthStatus>;
  last_checked_at: NullableTimestamp;
  last_success_at: NullableTimestamp;
  last_failure_at: NullableTimestamp;
  consecutive_failures: Defaulted<number>;
  latency_p95_ms_1h: Nullable<number>;
  error_rate_1h: ColumnType<string | null, number | null | undefined, number | null>;
  permission_gaps: DefaultedJson;
  known_limitations: DefaultedJson;
  detail: DefaultedJson;
  checked_by: ColumnType<HealthCheckSource, HealthCheckSource, HealthCheckSource>;
  created_at: CreatedAt;
  updated_at: Timestamp;
  revision: Revision;
};

export type IntegrationTables = {
  integration_connections: IntegrationConnectionsTable;
  integration_jobs: IntegrationJobsTable;
  execution_issue_links: ExecutionIssueLinksTable;
  adapter_health: AdapterHealthTable;
};
