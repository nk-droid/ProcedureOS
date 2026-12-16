import type { ColumnType } from 'kysely';

/**
 * Kysely shapes of the runtime tables the state repository reads and writes (migration
 * `0022_runtime_tables`, S10 design §3). JSON columns are written as JSON text: `pg` would send a
 * JavaScript array as a Postgres array. Decisions and checkpoints get their repositories with the
 * units that write them (T10-006 onwards); until then the queries read the columns declared here.
 */
type Json = ColumnType<unknown, string, string>;
type JsonNullable = ColumnType<unknown, string | null, string | null>;
type Stamp = ColumnType<Date, Date | string | undefined, Date | string>;
type StampNullable = ColumnType<Date | null, Date | string | null, Date | string | null>;
/** `bigint`, which `pg` returns as a string. */
type Big = ColumnType<string, number | string | undefined, number | string>;
type Fixed<T> = ColumnType<T, T, never>;

export type ExecutionRunsTable = {
  id: Fixed<string>;
  tenant_id: Fixed<string>;
  procedure_id: Fixed<string>;
  procedure_key: Fixed<string>;
  procedure_version_id: string;
  version_label: string;
  artifact_hash: string;
  context_contract_ref: string | null;
  rules_hash: string | null;
  authority_mode: string | null;
  qualification_scope_version_id: string | null;
  scope_hash: string | null;
  migration_application_id: string | null;
  state: string;
  block_reasons: Json;
  pause: JsonNullable;
  terminal: JsonNullable;
  context_revision: Big;
  decision_revision: Big;
  obligation_revision: Big;
  current_decision_id: string | null;
  current_snapshot_id: string | null;
  taken_routes: Json;
  final_decision_ack: JsonNullable;
  linked_issue_ref: ColumnType<unknown, string | null | undefined, string | null>;
  needs_advance: boolean;
  initiated_by: ColumnType<unknown, string, never>;
  requester_account_id: Fixed<string | null>;
  initiating_surface: Fixed<string>;
  inputs_hash: Fixed<string>;
  data_origin: Fixed<string>;
  namespace: Fixed<string | null>;
  correlation_id: Fixed<string>;
  started_at: StampNullable;
  completed_at: StampNullable;
  created_at: Stamp;
  updated_at: Stamp;
  revision: Big;
};

export type ExecutionVariablesTable = {
  tenant_id: Fixed<string>;
  run_id: Fixed<string>;
  key: Fixed<string>;
  version: Fixed<number>;
  is_current: boolean;
  value: ColumnType<unknown, string | null, never>;
  value_hash: Fixed<string>;
  sensitivity: Fixed<string>;
  source: Fixed<string>;
  written_by_step_id: Fixed<string | null>;
  decision_id: Fixed<string | null>;
  created_at: Stamp;
};

export type StepExecutionsTable = {
  id: Fixed<string>;
  tenant_id: Fixed<string>;
  run_id: Fixed<string>;
  node_id: Fixed<string>;
  node_type: Fixed<string>;
  token_key: Fixed<string>;
  attempt: Fixed<number>;
  iteration: Fixed<number>;
  state: string;
  outcome: string | null;
  block_reasons: Json;
  activation_kind: string;
  activated_by_decision_id: string | null;
  assignment_ref: string | null;
  due_at: StampNullable;
  ready_at: StampNullable;
  started_at: StampNullable;
  completed_at: StampNullable;
  completed_by: JsonNullable;
  completion_basis: JsonNullable;
  skip_reason: JsonNullable;
  waiver_id: string | null;
  superseded_by_step_id: string | null;
  exception_path: boolean;
  data_origin: Fixed<string>;
  created_at: Stamp;
  updated_at: Stamp;
  revision: Big;
};

export type ExecutionObligationsTable = {
  id: Fixed<string>;
  tenant_id: Fixed<string>;
  run_id: Fixed<string>;
  obligation_key: Fixed<string>;
  instance_seq: Fixed<number>;
  lifecycle: Fixed<string>;
  applicability: Fixed<string>;
  status: string;
  activation_state: string;
  activated_by_decision_id: Fixed<string>;
  activated_at: ColumnType<Date, Date | string, never>;
  activated_obligation_revision: ColumnType<string, number, never>;
  activating_rule_id: Fixed<string | null>;
  activating_facts: ColumnType<unknown, string, never>;
  governing_source: ColumnType<unknown, string, never>;
  evidence_contract_ref: string | null;
  approval_role_key: string | null;
  node_id: string | null;
  waivable: Fixed<boolean>;
  reuse_policy: Fixed<string>;
  current_decision_id: string;
  satisfied: JsonNullable;
  review_required: JsonNullable;
  waiver_id: string | null;
  condition_handoff: JsonNullable;
  tracked_on_qualification: boolean;
  status_changed_at: ColumnType<Date, Date | string, Date | string>;
  created_at: Stamp;
  updated_at: Stamp;
  revision: Big;
};

export type RuntimeTimersTable = {
  id: Fixed<string>;
  tenant_id: Fixed<string>;
  run_id: Fixed<string>;
  step_id: Fixed<string | null>;
  kind: Fixed<string>;
  fire_at: ColumnType<Date, Date | string, Date | string>;
  status: ColumnType<string, string | undefined, string>;
  job_key: Fixed<string>;
  payload: ColumnType<unknown, string | undefined, string>;
  fired_at: StampNullable;
  cancelled_reason: string | null;
  created_at: Stamp;
  updated_at: Stamp;
  revision: Big;
};

/** `decision_evaluations` (design §3.4): written once by the checkpoint service, never updated. */
export type DecisionEvaluationsTable = {
  id: Fixed<string>;
  tenant_id: Fixed<string>;
  run_id: Fixed<string>;
  evaluation_kind: Fixed<string>;
  checkpoint_id: Fixed<string | null>;
  checkpoint_attempt_key: Fixed<string>;
  node_id: Fixed<string | null>;
  execution_revision: ColumnType<string, number, never>;
  decision_revision: ColumnType<string, number, never>;
  obligation_revision: ColumnType<string, number, never>;
  supersedes_decision_id: Fixed<string | null>;
  procedure_version_id: Fixed<string>;
  artifact_hash: Fixed<string>;
  rules_hash: Fixed<string>;
  rule_set_provenance: Json;
  context_contract_ref: Fixed<string | null>;
  snapshot_id: Fixed<string | null>;
  snapshot_hash: Fixed<string | null>;
  inputs: Json;
  material_inputs_hash: Fixed<string>;
  evaluation_time: Fixed<Date>;
  principal: Json;
  rule_results: Json;
  matched_rule_ids: Fixed<string[]>;
  route: Fixed<string>;
  reason_codes: Fixed<string[]>;
  permitted_dispositions: Fixed<string[]>;
  activated_obligations: Json;
  runtime_core_version: Fixed<string>;
  evaluation_hash: Fixed<string>;
  data_origin: Fixed<string>;
};

/** `execution_checkpoints` (design §3.6): written once per checkpoint attempt. */
export type ExecutionCheckpointsTable = {
  id: Fixed<string>;
  tenant_id: Fixed<string>;
  run_id: Fixed<string>;
  kind: Fixed<string>;
  step_id: Fixed<string | null>;
  controlled_action: Fixed<string | null>;
  causation_id: Fixed<string>;
  snapshot_id: Fixed<string | null>;
  snapshot_hash: Fixed<string | null>;
  contract_ref: Fixed<string | null>;
  sources: Json;
  checked_at: Fixed<Date>;
  freshness_tolerance_seconds: Fixed<number | null>;
  oldest_source_checked_at: Fixed<Date | null>;
  freshness_ok: Fixed<boolean>;
  coverage_ok: Fixed<boolean>;
  block_codes: Fixed<string[]>;
  outcome: Fixed<string>;
  prior_decision_id: Fixed<string | null>;
  resulting_decision_id: Fixed<string | null>;
  resulting_decision_revision: ColumnType<string | null, number | null, never>;
  resulting_obligation_revision: ColumnType<string | null, number | null, never>;
  holds_evaluated: Json;
  principal: Json;
  consistency: Json;
  data_origin: Fixed<string>;
  created_at: Stamp;
};

export type RuntimeTables = {
  runtime_timers: RuntimeTimersTable;
  decision_evaluations: DecisionEvaluationsTable;
  execution_checkpoints: ExecutionCheckpointsTable;
  execution_runs: ExecutionRunsTable;
  execution_variables: ExecutionVariablesTable;
  step_executions: StepExecutionsTable;
  execution_obligations: ExecutionObligationsTable;
};
