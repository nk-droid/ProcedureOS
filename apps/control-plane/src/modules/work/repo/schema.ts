import type { ColumnType } from 'kysely';

/**
 * Kysely shapes of the work tables (migration `0028_work_core`, S11 design §3). JSON columns are
 * written as JSON text: `pg` would send a JavaScript array as a Postgres array.
 */
type Json = ColumnType<unknown, string, string>;
type Stamp = ColumnType<Date, Date | string | undefined, Date | string>;
type StampNullable = ColumnType<
  Date | null,
  Date | string | null | undefined,
  Date | string | null
>;
type Big = ColumnType<string, number | string | undefined, number | string>;
type Fixed<T> = ColumnType<T, T, never>;

export type FormsTable = {
  id: Fixed<string>;
  tenant_id: Fixed<string>;
  form_key: Fixed<string>;
  form_version: Fixed<string>;
  origin: Fixed<string>;
  procedure_version_id: Fixed<string | null>;
  node_id: Fixed<string | null>;
  schema_version: ColumnType<string, string | undefined, never>;
  definition: ColumnType<unknown, string, never>;
  definition_hash: Fixed<string>;
  created_by: Fixed<string | null>;
  data_origin: Fixed<string>;
  namespace: Fixed<string | null>;
  created_at: ColumnType<Date, never, never>;
};

export type AssignmentsTable = {
  id: Fixed<string>;
  tenant_id: Fixed<string>;
  run_id: Fixed<string>;
  step_id: Fixed<string>;
  node_id: Fixed<string>;
  attempt: Fixed<number>;
  kind: Fixed<string>;
  slot_key: Fixed<string>;
  stage_index: Fixed<number>;
  assignee_kind: Fixed<string>;
  assignee_account_id: Fixed<string | null>;
  pool_role_key: Fixed<string | null>;
  pool_mapping_key: Fixed<string | null>;
  status: string;
  claimed_by_account_id: ColumnType<string | null, string | null | undefined, string | null>;
  claimed_at: StampNullable;
  due_at: Fixed<Date | null>;
  priority: ColumnType<string, string | undefined, string>;
  source: Fixed<string>;
  supersedes_assignment_id: Fixed<string | null>;
  reason_code: ColumnType<string | null, string | null | undefined, string | null>;
  reason_text: ColumnType<string | null, string | null | undefined, string | null>;
  display: ColumnType<unknown, string, string>;
  step_revision_seen: Big;
  decision_revision_at_activation: Fixed<number>;
  closed_at: StampNullable;
  closed_reason: ColumnType<string | null, string | null | undefined, string | null>;
  data_origin: Fixed<string>;
  namespace: Fixed<string | null>;
  sandbox: Fixed<boolean>;
  created_at: Stamp;
  updated_at: Stamp;
  revision: Big;
};

export type StepInputsTable = {
  id: string;
  tenant_id: string;
  run_id: string;
  step_id: string;
  node_id: string;
  attempt: number;
  assignment_id: string | null;
  form_id: string;
  form_definition_hash: string;
  schema_version: string;
  payload: Json;
  restricted_payload: Buffer | null;
  payload_hash: string;
  outputs: Json;
  field_provenance: Json;
  agent_draft_id: string | null;
  attestations: Json;
  submitted_by_account_id: string;
  principal_type: string;
  authz_policy_version_id: string;
  decision_id: string | null;
  decision_revision: number;
  obligation_revision: number;
  data_origin: string;
  namespace: string | null;
  created_at: ColumnType<Date, never, never>;
};

export type ApprovalRecordsTable = {
  id: string;
  tenant_id: string;
  run_id: string;
  step_id: string;
  node_id: string;
  attempt: number;
  record_kind: string;
  withdraws_approval_id: string | null;
  decision_seq: number;
  slot_key: string;
  stage_index: number;
  outcome: string | null;
  comment: string | null;
  evidence_refs: Json;
  actor_account_id: string;
  principal_type: string;
  assignment_id: string | null;
  authz: Json;
  sod: Json;
  approval_policy_hash: string;
  decision_id: string;
  decision_revision: number;
  obligation_revision: number;
  execution_revision: Big;
  step_revision: Big;
  checkpoint_id: string;
  clearance_id: string;
  obligation_keys: string[];
  holds_checked_at: Date;
  aggregate_after: Json;
  decided_at: Date;
  correlation_id: string;
  data_origin: string;
  namespace: string | null;
  created_at: ColumnType<Date, never, never>;
};

export type WorkTables = {
  forms: FormsTable;
  assignments: AssignmentsTable;
  step_inputs: StepInputsTable;
  approval_records: ApprovalRecordsTable;
};
