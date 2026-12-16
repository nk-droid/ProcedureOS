-- 0025_evidence_core
-- Evidence core (S12 design §3.1, §3.4, §3.5; T12-005): registered evidence contracts, evidence
-- versions and their assessments, with forced tenant RLS and insert-only grants (class I): an
-- evidence row never changes, the effective state of a lineage is its latest version's latest
-- assessment (design §5.2). Object storage tables (evidence_objects, upload sessions) arrive with
-- uploads, which the R1 demo cut defers (PRG-DEC-02), so `evidence_records` has no `object_id`
-- yet. The acceptance CHECK (S12-DR-030) makes an ACCEPTED assessment with a failed check, or
-- with no verification method, impossible to store. Numbered after 0024; the integrator renumbers
-- at merge. Idempotent DDL only.

SET LOCAL lock_timeout = '5s';
SET LOCAL statement_timeout = '5min';

-- ---------------------------------------------------------------------------------------------
-- evidence_contracts (I, per version) — design §3.1
CREATE TABLE IF NOT EXISTS public.evidence_contracts (
  id text NOT NULL
    CONSTRAINT evidence_contracts_id_ck CHECK (id ~ '^evc_[0-7][0-9A-HJKMNP-TV-Z]{25}$'),
  tenant_id text NOT NULL CONSTRAINT evidence_contracts_tenant_fk REFERENCES public.tenants (id),
  contract_key text NOT NULL CONSTRAINT evidence_contracts_key_ck
    CHECK (contract_key ~ '^[a-z][a-z0-9-]{1,62}[a-z0-9]$'),
  contract_version text NOT NULL CONSTRAINT evidence_contracts_version_ck
    CHECK (contract_version ~ '^\d+\.\d+\.\d+$'),
  contract_ref text NOT NULL,
  definition jsonb NOT NULL CONSTRAINT evidence_contracts_definition_ck
    CHECK (jsonb_typeof(definition) = 'object'),
  definition_hash text NOT NULL CONSTRAINT evidence_contracts_hash_ck
    CHECK (definition_hash ~ '^sha256:[0-9a-f]{64}$'),
  schema_version text NOT NULL DEFAULT '1',
  source_package_ref text CONSTRAINT evidence_contracts_package_ck CHECK (length(source_package_ref) <= 200),
  first_procedure_version_id text CONSTRAINT evidence_contracts_first_version_ck
    CHECK (first_procedure_version_id ~ '^pv_[0-7][0-9A-HJKMNP-TV-Z]{25}$'),
  data_origin text NOT NULL DEFAULT 'LIVE' CONSTRAINT evidence_contracts_origin_ck
    CHECK (data_origin IN ('LIVE', 'SYNTHETIC', 'SANDBOX', 'RETROSPECTIVE')),
  namespace text CONSTRAINT evidence_contracts_namespace_ck CHECK (namespace ~ '^demo:[a-z0-9-]{1,40}$'),
  correlation_id text NOT NULL CONSTRAINT evidence_contracts_correlation_ck
    CHECK (correlation_id ~ '^cor_[0-7][0-9A-HJKMNP-TV-Z]{25}$'),
  created_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT evidence_contracts_pkey PRIMARY KEY (id),
  CONSTRAINT evidence_contracts_tenant_id_key UNIQUE (tenant_id, id),
  CONSTRAINT evidence_contracts_ref_key UNIQUE (tenant_id, contract_key, contract_version),
  CONSTRAINT evidence_contracts_ref_ck
    CHECK (contract_ref = 'evidence:' || contract_key || '@' || contract_version)
);
CREATE INDEX IF NOT EXISTS evidence_contracts_hash_idx
  ON public.evidence_contracts (tenant_id, definition_hash);

-- ---------------------------------------------------------------------------------------------
-- evidence_records (I, per version) — design §3.4
CREATE TABLE IF NOT EXISTS public.evidence_records (
  id text NOT NULL
    CONSTRAINT evidence_records_id_ck CHECK (id ~ '^evd_[0-7][0-9A-HJKMNP-TV-Z]{25}$'),
  tenant_id text NOT NULL CONSTRAINT evidence_records_tenant_fk REFERENCES public.tenants (id),
  lineage_id text NOT NULL
    CONSTRAINT evidence_records_lineage_ck CHECK (lineage_id ~ '^evd_[0-7][0-9A-HJKMNP-TV-Z]{25}$'),
  version_no integer NOT NULL CONSTRAINT evidence_records_version_ck CHECK (version_no >= 1),
  supersedes_id text
    CONSTRAINT evidence_records_supersedes_ck CHECK (supersedes_id ~ '^evd_[0-7][0-9A-HJKMNP-TV-Z]{25}$'),
  record_kind text NOT NULL CONSTRAINT evidence_records_kind_ck
    CHECK (record_kind IN ('SUBMISSION', 'REPLACEMENT', 'WITHDRAWAL', 'REUSE')),
  run_id text NOT NULL
    CONSTRAINT evidence_records_run_ck CHECK (run_id ~ '^run_[0-7][0-9A-HJKMNP-TV-Z]{25}$'),
  procedure_version_id text NOT NULL CONSTRAINT evidence_records_version_id_ck
    CHECK (procedure_version_id ~ '^pv_[0-7][0-9A-HJKMNP-TV-Z]{25}$'),
  step_id text CONSTRAINT evidence_records_step_ck CHECK (step_id ~ '^stp_[0-7][0-9A-HJKMNP-TV-Z]{25}$'),
  node_id text CONSTRAINT evidence_records_node_ck CHECK (length(node_id) BETWEEN 1 AND 128),
  obligation_id text NOT NULL
    CONSTRAINT evidence_records_obligation_ck CHECK (obligation_id ~ '^obl_[0-7][0-9A-HJKMNP-TV-Z]{25}$'),
  obligation_key text NOT NULL
    CONSTRAINT evidence_records_obligation_key_ck CHECK (length(obligation_key) BETWEEN 1 AND 128),
  decision_id text NOT NULL
    CONSTRAINT evidence_records_decision_ck CHECK (decision_id ~ '^dec_[0-7][0-9A-HJKMNP-TV-Z]{25}$'),
  decision_revision bigint NOT NULL CONSTRAINT evidence_records_decision_rev_ck CHECK (decision_revision >= 0),
  obligation_revision bigint NOT NULL CONSTRAINT evidence_records_obligation_rev_ck CHECK (obligation_revision >= 0),
  contract_id text NOT NULL,
  contract_ref text NOT NULL CONSTRAINT evidence_records_contract_ref_ck
    CHECK (contract_ref ~ '^evidence:[a-z][a-z0-9-]{1,62}[a-z0-9]@\d+\.\d+\.\d+$'),
  evidence_type text NOT NULL CONSTRAINT evidence_records_type_ck CHECK (evidence_type IN (
    'STRUCTURED_VALUE', 'ATTESTATION', 'APPROVAL_RECORD', 'JIRA_REFERENCE',
    'CONFLUENCE_REFERENCE', 'DOCUMENT_REFERENCE', 'DOCUMENT_UPLOAD')),
  payload jsonb CONSTRAINT evidence_records_payload_ck
    CHECK (jsonb_typeof(payload) = 'object' AND octet_length(payload::text) <= 65536),
  reference jsonb CONSTRAINT evidence_records_reference_ck CHECK (jsonb_typeof(reference) = 'object'),
  attestation jsonb CONSTRAINT evidence_records_attestation_ck
    CHECK (jsonb_typeof(attestation) = 'object' AND attestation ? 'statement'),
  content_hash text NOT NULL CONSTRAINT evidence_records_content_hash_ck
    CHECK (content_hash ~ '^sha256:[0-9a-f]{64}$'),
  duplicate_of text
    CONSTRAINT evidence_records_duplicate_ck CHECK (duplicate_of ~ '^evd_[0-7][0-9A-HJKMNP-TV-Z]{25}$'),
  declared_scope jsonb CONSTRAINT evidence_records_declared_scope_ck
    CHECK (jsonb_typeof(declared_scope) = 'object'),
  run_scope jsonb NOT NULL CONSTRAINT evidence_records_run_scope_ck
    CHECK (jsonb_typeof(run_scope) = 'object' AND run_scope ? 'scopeHash'),
  observed_at timestamptz,
  issued_at timestamptz,
  expires_at timestamptz,
  issuer_id text CONSTRAINT evidence_records_issuer_ck CHECK (length(issuer_id) <= 200),
  document_version text CONSTRAINT evidence_records_document_version_ck CHECK (length(document_version) <= 100),
  provenance_class text NOT NULL DEFAULT 'USER_PROVIDED' CONSTRAINT evidence_records_provenance_ck
    CHECK (provenance_class IN ('USER_PROVIDED', 'AUTHORITATIVE_SOURCE')),
  submitted_by jsonb NOT NULL CONSTRAINT evidence_records_submitted_by_ck
    CHECK (jsonb_typeof(submitted_by) = 'object' AND submitted_by ? 'type'),
  submitted_at timestamptz NOT NULL,
  reason text CONSTRAINT evidence_records_reason_ck CHECK (length(reason) <= 2000),
  withdrawal jsonb CONSTRAINT evidence_records_withdrawal_ck CHECK (jsonb_typeof(withdrawal) = 'object'),
  reuse_of_id text
    CONSTRAINT evidence_records_reuse_ck CHECK (reuse_of_id ~ '^evd_[0-7][0-9A-HJKMNP-TV-Z]{25}$'),
  sandbox boolean NOT NULL DEFAULT false,
  data_origin text NOT NULL DEFAULT 'LIVE' CONSTRAINT evidence_records_origin_ck
    CHECK (data_origin IN ('LIVE', 'SYNTHETIC', 'SANDBOX', 'RETROSPECTIVE')),
  namespace text CONSTRAINT evidence_records_namespace_ck CHECK (namespace ~ '^demo:[a-z0-9-]{1,40}$'),
  correlation_id text NOT NULL CONSTRAINT evidence_records_correlation_ck
    CHECK (correlation_id ~ '^cor_[0-7][0-9A-HJKMNP-TV-Z]{25}$'),
  created_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT evidence_records_pkey PRIMARY KEY (id),
  CONSTRAINT evidence_records_tenant_id_key UNIQUE (tenant_id, id),
  CONSTRAINT evidence_records_lineage_version_key UNIQUE (tenant_id, lineage_id, version_no),
  CONSTRAINT evidence_records_contract_fk FOREIGN KEY (tenant_id, contract_id)
    REFERENCES public.evidence_contracts (tenant_id, id),
  -- Version 1 starts its lineage; later versions name the version they supersede.
  CONSTRAINT evidence_records_first_version_ck CHECK (
    (version_no = 1) = (supersedes_id IS NULL) AND (version_no > 1 OR lineage_id = id)),
  CONSTRAINT evidence_records_attestation_type_ck
    CHECK ((evidence_type = 'ATTESTATION') = (attestation IS NOT NULL)),
  CONSTRAINT evidence_records_reason_required_ck
    CHECK (record_kind NOT IN ('REPLACEMENT', 'WITHDRAWAL') OR reason IS NOT NULL),
  CONSTRAINT evidence_records_withdrawal_kind_ck
    CHECK ((record_kind = 'WITHDRAWAL') = (withdrawal IS NOT NULL)),
  CONSTRAINT evidence_records_reuse_kind_ck CHECK ((record_kind = 'REUSE') = (reuse_of_id IS NOT NULL))
);
CREATE INDEX IF NOT EXISTS evidence_records_run_obligation_idx
  ON public.evidence_records (tenant_id, run_id, obligation_key);
CREATE INDEX IF NOT EXISTS evidence_records_obligation_head_idx
  ON public.evidence_records (tenant_id, obligation_id, lineage_id, version_no DESC);
CREATE INDEX IF NOT EXISTS evidence_records_step_idx ON public.evidence_records (tenant_id, step_id);
CREATE INDEX IF NOT EXISTS evidence_records_expiry_idx
  ON public.evidence_records (tenant_id, expires_at) WHERE expires_at IS NOT NULL;
CREATE INDEX IF NOT EXISTS evidence_records_content_hash_idx
  ON public.evidence_records (tenant_id, content_hash);

-- ---------------------------------------------------------------------------------------------
-- evidence_assessments (I) — design §3.5
CREATE TABLE IF NOT EXISTS public.evidence_assessments (
  id text NOT NULL
    CONSTRAINT evidence_assessments_id_ck CHECK (id ~ '^eva_[0-7][0-9A-HJKMNP-TV-Z]{25}$'),
  tenant_id text NOT NULL CONSTRAINT evidence_assessments_tenant_fk REFERENCES public.tenants (id),
  evidence_id text NOT NULL,
  contract_id text NOT NULL,
  run_id text NOT NULL
    CONSTRAINT evidence_assessments_run_ck CHECK (run_id ~ '^run_[0-7][0-9A-HJKMNP-TV-Z]{25}$'),
  obligation_id text NOT NULL
    CONSTRAINT evidence_assessments_obligation_ck CHECK (obligation_id ~ '^obl_[0-7][0-9A-HJKMNP-TV-Z]{25}$'),
  decision_id text NOT NULL
    CONSTRAINT evidence_assessments_decision_ck CHECK (decision_id ~ '^dec_[0-7][0-9A-HJKMNP-TV-Z]{25}$'),
  decision_revision bigint NOT NULL CONSTRAINT evidence_assessments_decision_rev_ck CHECK (decision_revision >= 0),
  obligation_revision bigint NOT NULL CONSTRAINT evidence_assessments_obligation_rev_ck CHECK (obligation_revision >= 0),
  scope_hash text NOT NULL CONSTRAINT evidence_assessments_scope_hash_ck
    CHECK (scope_hash ~ '^sha256:[0-9a-f]{64}$'),
  assessment_kind text NOT NULL CONSTRAINT evidence_assessments_kind_ck CHECK (assessment_kind IN (
    'AUTOMATED_INTAKE', 'VERIFIER', 'REVIEWER', 'INVALIDATION', 'REUSE', 'RECHECK')),
  schema_result text NOT NULL CONSTRAINT evidence_assessments_schema_ck
    CHECK (schema_result IN ('PASS', 'FAIL', 'NOT_EVALUATED', 'NOT_APPLICABLE')),
  applicability_result text NOT NULL CONSTRAINT evidence_assessments_applicability_ck
    CHECK (applicability_result IN ('PASS', 'FAIL', 'NOT_EVALUATED', 'NOT_APPLICABLE')),
  freshness_result text NOT NULL CONSTRAINT evidence_assessments_freshness_ck
    CHECK (freshness_result IN ('PASS', 'FAIL', 'NOT_EVALUATED', 'NOT_APPLICABLE')),
  integrity_result text NOT NULL CONSTRAINT evidence_assessments_integrity_ck
    CHECK (integrity_result IN ('PASS', 'FAIL', 'NOT_EVALUATED', 'NOT_APPLICABLE')),
  verification_method text NOT NULL CONSTRAINT evidence_assessments_method_ck CHECK (
    verification_method IN ('SUBMITTED_UNVERIFIED', 'HUMAN_ATTESTED', 'SOURCE_CONFIRMED',
      'NOT_VERIFIABLE_BY_CONFIGURED_METHOD')),
  acceptance text NOT NULL CONSTRAINT evidence_assessments_acceptance_ck
    CHECK (acceptance IN ('PENDING', 'ACCEPTED', 'REJECTED', 'INVALIDATED')),
  verifier jsonb NOT NULL CONSTRAINT evidence_assessments_verifier_ck
    CHECK (jsonb_typeof(verifier) = 'object' AND verifier ? 'kind'),
  statement text CONSTRAINT evidence_assessments_statement_ck CHECK (length(statement) <= 4000),
  reason_codes text[] NOT NULL DEFAULT '{}',
  reason_text text CONSTRAINT evidence_assessments_reason_text_ck CHECK (length(reason_text) <= 2000),
  freshness_valid_until timestamptz,
  supersedes_assessment_id text CONSTRAINT evidence_assessments_supersedes_ck
    CHECK (supersedes_assessment_id ~ '^eva_[0-7][0-9A-HJKMNP-TV-Z]{25}$'),
  trigger jsonb CONSTRAINT evidence_assessments_trigger_ck CHECK (jsonb_typeof(trigger) = 'object'),
  assessed_at timestamptz NOT NULL,
  data_origin text NOT NULL DEFAULT 'LIVE' CONSTRAINT evidence_assessments_origin_ck
    CHECK (data_origin IN ('LIVE', 'SYNTHETIC', 'SANDBOX', 'RETROSPECTIVE')),
  namespace text CONSTRAINT evidence_assessments_namespace_ck CHECK (namespace ~ '^demo:[a-z0-9-]{1,40}$'),
  correlation_id text NOT NULL CONSTRAINT evidence_assessments_correlation_ck
    CHECK (correlation_id ~ '^cor_[0-7][0-9A-HJKMNP-TV-Z]{25}$'),
  created_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT evidence_assessments_pkey PRIMARY KEY (id),
  CONSTRAINT evidence_assessments_tenant_id_key UNIQUE (tenant_id, id),
  CONSTRAINT evidence_assessments_evidence_fk FOREIGN KEY (tenant_id, evidence_id)
    REFERENCES public.evidence_records (tenant_id, id),
  CONSTRAINT evidence_assessments_contract_fk FOREIGN KEY (tenant_id, contract_id)
    REFERENCES public.evidence_contracts (tenant_id, id),
  -- S12-DR-030: acceptance needs every check to pass (or not apply) and a real method.
  CONSTRAINT evidence_assessments_acceptance_rule_ck CHECK (
    acceptance <> 'ACCEPTED' OR (
      schema_result = 'PASS'
      AND applicability_result = 'PASS'
      AND freshness_result IN ('PASS', 'NOT_APPLICABLE')
      AND integrity_result IN ('PASS', 'NOT_APPLICABLE')
      AND verification_method <> 'NOT_VERIFIABLE_BY_CONFIGURED_METHOD'))
);
CREATE INDEX IF NOT EXISTS evidence_assessments_evidence_idx
  ON public.evidence_assessments (tenant_id, evidence_id, obligation_id, id DESC);
CREATE INDEX IF NOT EXISTS evidence_assessments_run_idx
  ON public.evidence_assessments (tenant_id, run_id, obligation_id);
CREATE INDEX IF NOT EXISTS evidence_assessments_decision_idx
  ON public.evidence_assessments (tenant_id, decision_id);

-- ---------------------------------------------------------------------------------------------
-- RLS and grants: every table insert-only (class I); pos_app gets no UPDATE or DELETE.
SELECT kernel.apply_tenant_rls('public.evidence_contracts');
SELECT kernel.apply_tenant_rls('public.evidence_records');
SELECT kernel.apply_tenant_rls('public.evidence_assessments');
SELECT kernel.apply_insert_only('public.evidence_contracts');
SELECT kernel.apply_insert_only('public.evidence_records');
SELECT kernel.apply_insert_only('public.evidence_assessments');
