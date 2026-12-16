import type { ColumnType, Generated } from 'kysely';

/**
 * Kysely types for the qualification core tables (migration 0029_qualification_core). `jsonb`
 * columns are written as JSON text and read back parsed by node-postgres.
 */
type JsonColumn<T> = ColumnType<T, string, string>;
type Timestamp = ColumnType<Date, Date | string, Date | string>;
type CreatedAt = ColumnType<Date, Date | string | undefined, never>;
type UpdatedAt = ColumnType<Date, Date | string | undefined, Date | string>;

export type QualificationScopesTable = {
  id: string;
  tenant_id: string;
  scope_identity_key: string;
  scope_hash: string;
  version_no: Generated<number>;
  supersedes_scope_id: string | null;
  supplier_legal_entity_id: string | null;
  supplier_site_id: string | null;
  receiving_plant_id: string | null;
  subject_kind: string;
  subject_id: string | null;
  subject_revision: string | null;
  controlled_revision: string | null;
  membership_revision: number | null;
  membership_rules: JsonColumn<unknown> | null;
  membership_rules_hash: string | null;
  resolution_status: 'RESOLVED' | 'AMBIGUOUS' | 'UNRESOLVED';
  resolution: JsonColumn<unknown>;
  review_status: 'AUTO_RESOLVED' | 'PROPOSED' | 'APPROVED' | 'REJECTED';
  proposed_by: JsonColumn<unknown> | null;
  reviewed_by: JsonColumn<unknown> | null;
  review_reason: string | null;
  external_refs: ColumnType<unknown, string | undefined, never>;
  source_snapshot_id: string | null;
  run_id: string | null;
  created_by: JsonColumn<unknown>;
  data_origin: string;
  namespace: string | null;
  created_at: CreatedAt;
};

export type QualificationRecordsTable = {
  id: string;
  tenant_id: string;
  scope_id: string;
  scope_hash: string;
  scope_identity_key: string;
  procedure_version_id: string;
  run_id: string;
  decision_id: string;
  decision_revision: number;
  obligation_revision: number;
  decision_step_id: string;
  route: string;
  disposition: string;
  prior_disposition: string | null;
  disposition_reason: string | null;
  issued_at: Timestamp;
  effective_from: Timestamp;
  valid_until: Timestamp | null;
  effective_until: Timestamp | null;
  is_current: Generated<boolean>;
  supersedes_record_id: string | null;
  superseded_by_record_id: string | null;
  restriction_policy_ref: string | null;
  authority_mode: 'INTERNAL_RECORD' | 'EXTERNAL_SYSTEM';
  authority: JsonColumn<unknown>;
  external_status: string;
  external_last_confirmed_at: Timestamp | null;
  current_application_id: string | null;
  evidence_bundle_hash: string;
  evidence_assessment_ids: string[];
  approval_ids: string[];
  finding_refs: JsonColumn<unknown>;
  decision_basis: JsonColumn<unknown>;
  decision_basis_hash: string;
  disposition_input: JsonColumn<unknown>;
  decided_by: JsonColumn<unknown>;
  requalification_case_id: string | null;
  sandbox: boolean;
  data_origin: string;
  namespace: string | null;
  revision: Generated<number>;
  created_at: CreatedAt;
  updated_at: UpdatedAt;
};

export type QualificationRestrictionsTable = {
  id: string;
  tenant_id: string;
  record_id: string;
  ordinal: number;
  kind: string;
  parameters: JsonColumn<unknown>;
  policy_rule_ref: string;
  is_condition: boolean;
  condition_obligation_id: string | null;
  owner: JsonColumn<unknown>;
  due_at: Timestamp | null;
  breach_policy: string | null;
  follow_up: JsonColumn<unknown>;
  status: Generated<string>;
  valid_until: Timestamp;
  status_basis: JsonColumn<unknown> | null;
  data_origin: string;
  namespace: string | null;
  revision: Generated<number>;
  created_at: CreatedAt;
  updated_at: UpdatedAt;
};

export type QualificationTables = {
  qualification_scopes: QualificationScopesTable;
  qualification_records: QualificationRecordsTable;
  qualification_restrictions: QualificationRestrictionsTable;
};
