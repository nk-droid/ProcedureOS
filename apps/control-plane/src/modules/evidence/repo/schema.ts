import type { ColumnType } from 'kysely';

/**
 * Kysely shapes of the evidence tables (migration `0025_evidence_core`, S12 design §3). Every
 * table is insert-only, so each column is selectable and insertable and none is updatable. JSON
 * columns are written as JSON text: `pg` would send a JavaScript array as a Postgres array.
 */
type Json = ColumnType<unknown, string, never>;
type JsonNullable = ColumnType<unknown, string | null | undefined, never>;
type Stamp = ColumnType<Date, Date | string, never>;
type StampNullable = ColumnType<Date | null, Date | string | null | undefined, never>;
type Created = ColumnType<Date, Date | string | undefined, never>;
/** `bigint`, which `pg` returns as a string. */
type Big = ColumnType<string, number | string, never>;
type Opt<T> = ColumnType<T | null, T | null | undefined, never>;
type Fixed<T> = ColumnType<T, T, never>;

export type EvidenceContractsTable = {
  id: Fixed<string>;
  tenant_id: Fixed<string>;
  contract_key: Fixed<string>;
  contract_version: Fixed<string>;
  contract_ref: Fixed<string>;
  definition: Json;
  definition_hash: Fixed<string>;
  schema_version: ColumnType<string, string | undefined, never>;
  source_package_ref: Opt<string>;
  first_procedure_version_id: Opt<string>;
  data_origin: ColumnType<string, string | undefined, never>;
  namespace: Opt<string>;
  correlation_id: Fixed<string>;
  created_at: Created;
};

export type EvidenceRecordsTable = {
  id: Fixed<string>;
  tenant_id: Fixed<string>;
  lineage_id: Fixed<string>;
  version_no: Fixed<number>;
  supersedes_id: Opt<string>;
  record_kind: Fixed<string>;
  run_id: Fixed<string>;
  procedure_version_id: Fixed<string>;
  step_id: Opt<string>;
  node_id: Opt<string>;
  obligation_id: Fixed<string>;
  obligation_key: Fixed<string>;
  decision_id: Fixed<string>;
  decision_revision: Big;
  obligation_revision: Big;
  contract_id: Fixed<string>;
  contract_ref: Fixed<string>;
  evidence_type: Fixed<string>;
  payload: JsonNullable;
  reference: JsonNullable;
  attestation: JsonNullable;
  content_hash: Fixed<string>;
  duplicate_of: Opt<string>;
  declared_scope: JsonNullable;
  run_scope: Json;
  observed_at: StampNullable;
  issued_at: StampNullable;
  expires_at: StampNullable;
  issuer_id: Opt<string>;
  document_version: Opt<string>;
  provenance_class: ColumnType<string, string | undefined, never>;
  submitted_by: Json;
  submitted_at: Stamp;
  reason: Opt<string>;
  withdrawal: JsonNullable;
  reuse_of_id: Opt<string>;
  sandbox: ColumnType<boolean, boolean | undefined, never>;
  data_origin: ColumnType<string, string | undefined, never>;
  namespace: Opt<string>;
  correlation_id: Fixed<string>;
  created_at: Created;
};

export type EvidenceAssessmentsTable = {
  id: Fixed<string>;
  tenant_id: Fixed<string>;
  evidence_id: Fixed<string>;
  contract_id: Fixed<string>;
  run_id: Fixed<string>;
  obligation_id: Fixed<string>;
  decision_id: Fixed<string>;
  decision_revision: Big;
  obligation_revision: Big;
  scope_hash: Fixed<string>;
  assessment_kind: Fixed<string>;
  schema_result: Fixed<string>;
  applicability_result: Fixed<string>;
  freshness_result: Fixed<string>;
  integrity_result: Fixed<string>;
  verification_method: Fixed<string>;
  acceptance: Fixed<string>;
  verifier: Json;
  statement: Opt<string>;
  reason_codes: ColumnType<string[], string[], never>;
  reason_text: Opt<string>;
  freshness_valid_until: StampNullable;
  supersedes_assessment_id: Opt<string>;
  trigger: JsonNullable;
  assessed_at: Stamp;
  data_origin: ColumnType<string, string | undefined, never>;
  namespace: Opt<string>;
  correlation_id: Fixed<string>;
  created_at: Created;
};

export type EvidenceTables = {
  evidence_contracts: EvidenceContractsTable;
  evidence_records: EvidenceRecordsTable;
  evidence_assessments: EvidenceAssessmentsTable;
};
