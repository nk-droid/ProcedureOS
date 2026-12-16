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

export type DraftStatus = 'OPEN' | 'LOCKED_IN_REVIEW' | 'CLOSED_PUBLISHED' | 'ABANDONED';

export type ProcedureDraftsTable = {
  id: string;
  tenant_id: string;
  procedure_id: string;
  status: DraftStatus;
  origin: string;
  origin_ref: string | null;
  base_version_id: string | null;
  document: JsonColumn<Record<string, unknown>>;
  document_hash: string;
  yaml_text: string | null;
  yaml_valid: boolean;
  schema_version: string;
  node_count: number;
  last_compilation_id: string | null;
  last_compilation_hash: string | null;
  last_compilation_error_count: number | null;
  contributors: JsonColumn<unknown[]>;
  source_snapshot_ids: string[];
  current_candidate_version_id: string | null;
  last_saved_by: string;
  last_save_kind: string;
  last_idempotency_key: string | null;
  created_at: CreatedAt;
  updated_at: Timestamp;
  revision: ColumnType<string, number | string | undefined, number | string>;
};

export type ProcedureDraftRevisionsTable = {
  id: string;
  tenant_id: string;
  draft_id: string;
  draft_revision: number | string;
  kind: string;
  document: JsonColumn<Record<string, unknown>>;
  document_hash: string;
  yaml_text: string | null;
  saved_by: string;
  edit_session_id: string | null;
  created_at: CreatedAt;
};

export type ProcedureVersionsTable = {
  id: string;
  tenant_id: string;
  procedure_id: string;
  procedure_key: string;
  semver: string;
  semver_sort: string;
  state: string;
  draft_id: string;
  draft_revision: number | string;
  base_version_id: string | null;
  pdl_document: JsonColumn<Record<string, unknown>>;
  pdl_hash: string;
  pdl_schema_version: string;
  yaml_text: string | null;
  compilation_id: string;
  ir: JsonColumn<unknown>;
  ir_hash: string;
  ir_schema_version: string;
  compiler_version: string;
  compiler_options_hash: string;
  candidate_hash: string;
  release_notes: string;
  effective_from_mode: 'AT_PUBLICATION' | 'FIXED';
  requested_effective_from: Timestamp | null;
  effective_until: Timestamp | null;
  applicability: JsonColumn<unknown>;
  applicability_hash: string;
  review_policy: JsonColumn<unknown>;
  gate_policy: JsonColumn<unknown>;
  change_review_id: string | null;
  contributors: JsonColumn<unknown[]>;
  submitted_by: string;
  submitted_at: Timestamp;
  returned_reason: string | null;
  approved_at: Timestamp | null;
  effective_from: Timestamp | null;
  published_at: Timestamp | null;
  published_by: string | null;
  approvals_digest: string | null;
  test_evidence: JsonColumn<unknown> | null;
  coverage_ledger_digest: string | null;
  gate_results: JsonColumn<unknown> | null;
  artifact_manifest: JsonColumn<unknown> | null;
  artifact_hash: string | null;
  signature: string | null;
  signing_key_id: string | null;
  signature_status: string | null;
  updated_at: Timestamp;
  revision: ColumnType<string, number | string | undefined, number | string>;
};

export type ProcedureReviewsTable = {
  id: string;
  tenant_id: string;
  version_id: string;
  reviewer_account_id: string;
  requested_by: string | null;
  status: 'PENDING' | 'DECIDED' | 'WITHDRAWN' | 'SUPERSEDED';
  candidate_hash: string;
  annotations: JsonColumn<unknown[]>;
  decision_approval_id: string | null;
  updated_at: Timestamp;
  revision: ColumnType<string, number | string | undefined, number | string>;
};

export type ProcedureApprovalsTable = {
  id: string;
  tenant_id: string;
  version_id: string;
  review_id: string;
  reviewer_account_id: string;
  outcome: 'APPROVE' | 'REJECT' | 'REQUEST_CHANGES';
  candidate_hash: string;
  rationale: string | null;
  independence: 'INDEPENDENT' | 'CONTRIBUTOR';
  counted: boolean;
  reviewer_role_keys: string[];
  authz_decision_id: string;
  authz_policy_version: string;
  decided_at: Timestamp;
};

export type ProcedureTables = {
  procedures: ProceduresTable;
  procedure_drafts: ProcedureDraftsTable;
  procedure_draft_revisions: ProcedureDraftRevisionsTable;
  procedure_versions: ProcedureVersionsTable;
  procedure_reviews: ProcedureReviewsTable;
  procedure_approvals: ProcedureApprovalsTable;
};
