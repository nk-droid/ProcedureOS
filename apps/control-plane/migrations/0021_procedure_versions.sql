-- 0021_procedure_versions
-- Procedure versions with the immutability guard (INV-02, S09-DR-033) and their release records:
-- dependencies, source snapshots, reviews and approvals (S09 design §3.4–3.8). The content of a
-- version never changes; its publication columns are written once, at the APPROVED → PUBLISHED
-- transition; only the lifecycle columns move, along the §5.1 table the guard trigger repeats.
-- Rows are never deleted. The guard raises SQLSTATE P0901 (VERSION_IMMUTABLE). References are
-- composite (tenant_id, id). Also closes the references 0020 left open. Idempotent DDL only.

SET LOCAL lock_timeout = '5s';
SET LOCAL statement_timeout = '5min';

-- ---------------------------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.procedure_versions (
  id text NOT NULL CONSTRAINT procedure_versions_id_ck CHECK (id ~ '^pv_[0-7][0-9A-HJKMNP-TV-Z]{25}$'),
  tenant_id text NOT NULL CONSTRAINT procedure_versions_tenant_fk REFERENCES public.tenants (id),
  procedure_id text NOT NULL,
  procedure_key text NOT NULL CONSTRAINT procedure_versions_key_ck CHECK (
    procedure_key ~ '^[a-z][a-z0-9-]*(\.[a-z][a-z0-9-]*){0,7}$' AND length(procedure_key) <= 128),
  semver text NOT NULL CONSTRAINT procedure_versions_semver_ck CHECK (
    semver ~ '^(0|[1-9][0-9]{0,8})\.(0|[1-9][0-9]{0,8})\.(0|[1-9][0-9]{0,8})$'),
  semver_sort integer[] NOT NULL CONSTRAINT procedure_versions_semver_sort_ck CHECK (
    semver_sort = ARRAY[split_part(semver, '.', 1)::integer, split_part(semver, '.', 2)::integer,
                        split_part(semver, '.', 3)::integer]),
  -- A DRAFT row is a returned candidate; the editable copy is procedure_drafts (design §5.1).
  state text NOT NULL DEFAULT 'IN_REVIEW' CONSTRAINT procedure_versions_state_ck CHECK (state IN (
    'DRAFT', 'IN_REVIEW', 'APPROVED', 'PUBLISHED', 'SUPERSEDED', 'SUSPENDED', 'RETIRED')),
  draft_id text NOT NULL,
  draft_revision bigint NOT NULL CONSTRAINT procedure_versions_draft_revision_ck CHECK (draft_revision >= 1),
  base_version_id text,
  -- Content (immutable after insert).
  pdl_document jsonb NOT NULL CONSTRAINT procedure_versions_pdl_ck CHECK (jsonb_typeof(pdl_document) = 'object'),
  pdl_hash text NOT NULL CONSTRAINT procedure_versions_pdl_hash_ck CHECK (pdl_hash ~ '^sha256:[0-9a-f]{64}$'),
  pdl_schema_version text NOT NULL CONSTRAINT procedure_versions_pdl_schema_ck
    CHECK (char_length(pdl_schema_version) BETWEEN 1 AND 32),
  yaml_text text CONSTRAINT procedure_versions_yaml_ck CHECK (octet_length(yaml_text) <= 2097152),
  compilation_id text NOT NULL CONSTRAINT procedure_versions_compilation_ck
    CHECK (compilation_id ~ '^cmp_[0-7][0-9A-HJKMNP-TV-Z]{25}$'),
  ir jsonb NOT NULL CONSTRAINT procedure_versions_ir_ck CHECK (jsonb_typeof(ir) = 'object'),
  ir_hash text NOT NULL CONSTRAINT procedure_versions_ir_hash_ck CHECK (ir_hash ~ '^sha256:[0-9a-f]{64}$'),
  ir_schema_version text NOT NULL CONSTRAINT procedure_versions_ir_schema_ck
    CHECK (char_length(ir_schema_version) BETWEEN 1 AND 32),
  compiler_version text NOT NULL CONSTRAINT procedure_versions_compiler_ck
    CHECK (char_length(compiler_version) BETWEEN 1 AND 64),
  compiler_options_hash text NOT NULL CONSTRAINT procedure_versions_options_hash_ck
    CHECK (compiler_options_hash ~ '^sha256:[0-9a-f]{64}$'),
  candidate_hash text NOT NULL CONSTRAINT procedure_versions_candidate_hash_ck
    CHECK (candidate_hash ~ '^sha256:[0-9a-f]{64}$'),
  release_notes text NOT NULL CONSTRAINT procedure_versions_notes_ck
    CHECK (char_length(release_notes) BETWEEN 1 AND 20000),
  effective_from_mode text NOT NULL CONSTRAINT procedure_versions_mode_ck
    CHECK (effective_from_mode IN ('AT_PUBLICATION', 'FIXED')),
  requested_effective_from timestamptz,
  effective_until timestamptz,
  applicability jsonb NOT NULL DEFAULT '{"kind": "ALL_SCOPES"}'::jsonb
    CONSTRAINT procedure_versions_applicability_ck CHECK (jsonb_typeof(applicability) = 'object'),
  applicability_hash text NOT NULL CONSTRAINT procedure_versions_applicability_hash_ck
    CHECK (applicability_hash ~ '^sha256:[0-9a-f]{64}$'),
  review_policy jsonb NOT NULL CONSTRAINT procedure_versions_review_policy_ck
    CHECK (jsonb_typeof(review_policy) = 'object'),
  gate_policy jsonb NOT NULL CONSTRAINT procedure_versions_gate_policy_ck
    CHECK (jsonb_typeof(gate_policy) = 'object'),
  change_review_id text CONSTRAINT procedure_versions_change_review_ck
    CHECK (change_review_id ~ '^chg_[0-7][0-9A-HJKMNP-TV-Z]{25}$'),
  contributors jsonb NOT NULL CONSTRAINT procedure_versions_contributors_ck
    CHECK (jsonb_typeof(contributors) = 'array' AND jsonb_array_length(contributors) <= 200),
  submitted_by text NOT NULL CONSTRAINT procedure_versions_submitted_by_ck
    CHECK (submitted_by ~ '^(user|agent|app|job):' AND length(submitted_by) <= 400),
  submitted_at timestamptz NOT NULL,
  -- Publication columns: NULL until publication, then write-once (guard trigger).
  effective_from timestamptz,
  published_at timestamptz,
  published_by text CONSTRAINT procedure_versions_published_by_ck
    CHECK (published_by ~ '^(user|agent|app|job):' AND length(published_by) <= 400),
  approvals_digest text CONSTRAINT procedure_versions_approvals_digest_ck
    CHECK (approvals_digest ~ '^sha256:[0-9a-f]{64}$'),
  test_evidence jsonb CONSTRAINT procedure_versions_test_evidence_ck CHECK (jsonb_typeof(test_evidence) = 'object'),
  coverage_ledger_digest text CONSTRAINT procedure_versions_coverage_digest_ck
    CHECK (coverage_ledger_digest ~ '^sha256:[0-9a-f]{64}$'),
  gate_results jsonb CONSTRAINT procedure_versions_gate_results_ck CHECK (jsonb_typeof(gate_results) = 'array'),
  artifact_manifest jsonb CONSTRAINT procedure_versions_manifest_ck CHECK (jsonb_typeof(artifact_manifest) = 'object'),
  artifact_hash text CONSTRAINT procedure_versions_artifact_hash_ck CHECK (artifact_hash ~ '^sha256:[0-9a-f]{64}$'),
  signature text CONSTRAINT procedure_versions_signature_ck CHECK (char_length(signature) BETWEEN 1 AND 4096),
  signing_key_id text CONSTRAINT procedure_versions_key_id_ck CHECK (char_length(signing_key_id) BETWEEN 1 AND 256),
  signature_status text CONSTRAINT procedure_versions_signature_status_ck
    CHECK (signature_status IN ('SIGNED', 'UNSIGNED_NO_KEY')),
  -- Lifecycle columns (mutable along design §5.1).
  returned_reason text CONSTRAINT procedure_versions_returned_reason_ck
    CHECK (returned_reason IN ('CHANGES_REQUESTED', 'REJECTED', 'WITHDRAWN')),
  approved_at timestamptz,
  superseded_at timestamptz,
  superseded_by_version_id text,
  suspended_at timestamptz,
  suspended_by text CONSTRAINT procedure_versions_suspended_by_ck
    CHECK (suspended_by ~ '^(user|agent|app|job):' AND length(suspended_by) <= 400),
  suspension_reason text CONSTRAINT procedure_versions_suspension_reason_ck
    CHECK (char_length(suspension_reason) BETWEEN 1 AND 2000),
  suspension_severity text CONSTRAINT procedure_versions_suspension_severity_ck
    CHECK (suspension_severity IN ('STANDARD', 'EMERGENCY')),
  reinstated_at timestamptz,
  reinstated_by text CONSTRAINT procedure_versions_reinstated_by_ck
    CHECK (reinstated_by ~ '^(user|agent|app|job):' AND length(reinstated_by) <= 400),
  retired_at timestamptz,
  retired_by text CONSTRAINT procedure_versions_retired_by_ck
    CHECK (retired_by ~ '^(user|agent|app|job):' AND length(retired_by) <= 400),
  retirement_reason text CONSTRAINT procedure_versions_retirement_reason_ck
    CHECK (char_length(retirement_reason) BETWEEN 1 AND 2000),
  integrity_status text NOT NULL DEFAULT 'UNVERIFIED' CONSTRAINT procedure_versions_integrity_ck
    CHECK (integrity_status IN ('UNVERIFIED', 'VERIFIED', 'INTEGRITY_FAILED')),
  integrity_checked_at timestamptz,
  data_origin text NOT NULL DEFAULT 'LIVE' CONSTRAINT procedure_versions_data_origin_ck
    CHECK (data_origin IN ('LIVE', 'SYNTHETIC', 'SANDBOX', 'RETROSPECTIVE')),
  namespace text CONSTRAINT procedure_versions_namespace_ck CHECK (namespace ~ '^demo:[a-z0-9-]{1,40}$'),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  revision bigint NOT NULL DEFAULT 1 CONSTRAINT procedure_versions_revision_ck CHECK (revision >= 1),
  CONSTRAINT procedure_versions_pkey PRIMARY KEY (id),
  CONSTRAINT procedure_versions_tenant_key UNIQUE (tenant_id, id),
  CONSTRAINT procedure_versions_semver_key UNIQUE (tenant_id, procedure_id, semver),
  CONSTRAINT procedure_versions_procedure_fk FOREIGN KEY (tenant_id, procedure_id)
    REFERENCES public.procedures (tenant_id, id),
  CONSTRAINT procedure_versions_draft_fk FOREIGN KEY (tenant_id, draft_id)
    REFERENCES public.procedure_drafts (tenant_id, id),
  CONSTRAINT procedure_versions_base_fk FOREIGN KEY (tenant_id, base_version_id)
    REFERENCES public.procedure_versions (tenant_id, id),
  CONSTRAINT procedure_versions_superseded_by_fk FOREIGN KEY (tenant_id, superseded_by_version_id)
    REFERENCES public.procedure_versions (tenant_id, id),
  CONSTRAINT procedure_versions_fixed_ck CHECK (
    (effective_from_mode = 'FIXED') = (requested_effective_from IS NOT NULL)),
  CONSTRAINT procedure_versions_window_ck CHECK (
    effective_until IS NULL OR effective_from IS NULL OR effective_until > effective_from),
  -- A version past review has been published: its publication record is complete.
  CONSTRAINT procedure_versions_published_ck CHECK (
    state NOT IN ('PUBLISHED', 'SUPERSEDED', 'SUSPENDED', 'RETIRED')
    OR (artifact_hash IS NOT NULL AND published_at IS NOT NULL AND effective_from IS NOT NULL
        AND published_by IS NOT NULL AND artifact_manifest IS NOT NULL
        AND signature_status IS NOT NULL)),
  CONSTRAINT procedure_versions_signed_ck CHECK (
    signature_status IS DISTINCT FROM 'SIGNED' OR (signature IS NOT NULL AND signing_key_id IS NOT NULL))
);

-- One candidate in review or approved per draft.
CREATE UNIQUE INDEX IF NOT EXISTS procedure_versions_open_candidate_key
  ON public.procedure_versions (draft_id) WHERE state IN ('IN_REVIEW', 'APPROVED');
-- Version selection (design §5.7).
CREATE INDEX IF NOT EXISTS procedure_versions_selection_idx
  ON public.procedure_versions (tenant_id, procedure_key, effective_from DESC, semver_sort DESC)
  WHERE effective_from IS NOT NULL;
CREATE INDEX IF NOT EXISTS procedure_versions_state_idx
  ON public.procedure_versions (tenant_id, procedure_id, state);

-- ---------------------------------------------------------------------------------------------
-- The guard (S09-DR-033). The columns an UPDATE may touch are the lifecycle and publication
-- columns; everything else is content. Publication columns are set only by the APPROVED →
-- PUBLISHED transition and never changed afterwards. State changes follow design §5.1.
CREATE OR REPLACE FUNCTION procedure_fn.versions_guard() RETURNS trigger
LANGUAGE plpgsql SECURITY INVOKER SET search_path = pg_catalog AS $$
DECLARE
  publication_cols constant text[] := ARRAY['effective_from', 'published_at', 'published_by',
    'approvals_digest', 'test_evidence', 'coverage_ledger_digest', 'gate_results',
    'artifact_manifest', 'artifact_hash', 'signature', 'signing_key_id', 'signature_status'];
  lifecycle_cols constant text[] := ARRAY['state', 'returned_reason', 'approved_at',
    'superseded_at', 'superseded_by_version_id', 'suspended_at', 'suspended_by',
    'suspension_reason', 'suspension_severity', 'reinstated_at', 'reinstated_by', 'retired_at',
    'retired_by', 'retirement_reason', 'integrity_status', 'integrity_checked_at', 'updated_at',
    'revision'];
  old_row constant jsonb := to_jsonb(OLD);
  new_row constant jsonb := to_jsonb(NEW);
  col text;
  was jsonb;
  now_value jsonb;
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION USING ERRCODE = 'P0901', MESSAGE = 'VERSION_IMMUTABLE',
      DETAIL = format('procedure version %s cannot be deleted', OLD.id);
  END IF;

  IF (old_row - publication_cols - lifecycle_cols) IS DISTINCT FROM
     (new_row - publication_cols - lifecycle_cols) THEN
    RAISE EXCEPTION USING ERRCODE = 'P0901', MESSAGE = 'VERSION_IMMUTABLE',
      DETAIL = format('the content of procedure version %s cannot change', OLD.id);
  END IF;

  FOREACH col IN ARRAY publication_cols LOOP
    was := old_row -> col;
    now_value := new_row -> col;
    IF was IS DISTINCT FROM now_value THEN
      IF was <> 'null'::jsonb THEN
        RAISE EXCEPTION USING ERRCODE = 'P0901', MESSAGE = 'VERSION_IMMUTABLE',
          DETAIL = format('%I of procedure version %s is already set', col, OLD.id);
      ELSIF NOT (OLD.state = 'APPROVED' AND NEW.state = 'PUBLISHED') THEN
        RAISE EXCEPTION USING ERRCODE = 'P0901', MESSAGE = 'VERSION_IMMUTABLE',
          DETAIL = format('%I of procedure version %s is set only by publication', col, OLD.id);
      END IF;
    END IF;
  END LOOP;

  IF NEW.state IS DISTINCT FROM OLD.state AND NOT (
    (OLD.state = 'IN_REVIEW' AND NEW.state IN ('APPROVED', 'DRAFT'))
    OR (OLD.state = 'APPROVED' AND NEW.state IN ('PUBLISHED', 'DRAFT'))
    OR (OLD.state = 'PUBLISHED' AND NEW.state IN ('SUPERSEDED', 'SUSPENDED', 'RETIRED'))
    OR (OLD.state = 'SUSPENDED' AND NEW.state IN ('PUBLISHED', 'RETIRED'))
    OR (OLD.state = 'SUPERSEDED' AND NEW.state = 'RETIRED')
  ) THEN
    RAISE EXCEPTION USING ERRCODE = 'P0901', MESSAGE = 'VERSION_IMMUTABLE',
      DETAIL = format('procedure version %s cannot move from %s to %s', OLD.id, OLD.state, NEW.state);
  END IF;
  RETURN NEW;
END
$$;

-- A version is born IN_REVIEW with no publication record.
CREATE OR REPLACE FUNCTION procedure_fn.versions_insert_guard() RETURNS trigger
LANGUAGE plpgsql SECURITY INVOKER SET search_path = pg_catalog AS $$
BEGIN
  IF NEW.state <> 'IN_REVIEW' OR NEW.effective_from IS NOT NULL OR NEW.published_at IS NOT NULL
     OR NEW.published_by IS NOT NULL OR NEW.artifact_hash IS NOT NULL
     OR NEW.artifact_manifest IS NOT NULL OR NEW.signature_status IS NOT NULL
     OR NEW.approved_at IS NOT NULL THEN
    RAISE EXCEPTION USING ERRCODE = 'P0901', MESSAGE = 'VERSION_IMMUTABLE',
      DETAIL = format('procedure version %s must be inserted IN_REVIEW and unpublished', NEW.id);
  END IF;
  RETURN NEW;
END
$$;

CREATE OR REPLACE FUNCTION procedure_fn.versions_no_truncate() RETURNS trigger
LANGUAGE plpgsql SECURITY INVOKER SET search_path = pg_catalog AS $$
BEGIN
  RAISE EXCEPTION USING ERRCODE = 'P0901', MESSAGE = 'VERSION_IMMUTABLE',
    DETAIL = 'procedure versions cannot be truncated';
END
$$;

SELECT kernel.ensure_trigger('public.procedure_versions', 'procedure_versions_guard',
  'BEFORE UPDATE OR DELETE ON $table FOR EACH ROW EXECUTE FUNCTION procedure_fn.versions_guard()');
SELECT kernel.ensure_trigger('public.procedure_versions', 'procedure_versions_insert_guard',
  'BEFORE INSERT ON $table FOR EACH ROW EXECUTE FUNCTION procedure_fn.versions_insert_guard()');
SELECT kernel.ensure_trigger('public.procedure_versions', 'procedure_versions_no_truncate',
  'BEFORE TRUNCATE ON $table FOR EACH STATEMENT EXECUTE FUNCTION procedure_fn.versions_no_truncate()');

-- ---------------------------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.procedure_dependencies (
  tenant_id text NOT NULL CONSTRAINT procedure_dependencies_tenant_fk REFERENCES public.tenants (id),
  version_id text NOT NULL,
  kind text NOT NULL CONSTRAINT procedure_dependencies_kind_ck CHECK (kind IN (
    'CONTEXT_CONTRACT', 'FACT_SCHEMA', 'DECISION_OUTPUT_SCHEMA', 'EVIDENCE_CONTRACT', 'FORM',
    'ACTION', 'CONTEXT_ADAPTER', 'GRAPH_QUERY', 'POLICY', 'PACKAGE', 'SUBPROCEDURE',
    'ROLE_BINDING')),
  dep_key text NOT NULL CONSTRAINT procedure_dependencies_key_ck CHECK (char_length(dep_key) BETWEEN 1 AND 128),
  dep_version text CONSTRAINT procedure_dependencies_version_ck
    CHECK (dep_version ~ '^(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)$' AND length(dep_version) <= 32),
  dep_hash text CONSTRAINT procedure_dependencies_hash_ck CHECK (dep_hash ~ '^sha256:[0-9a-f]{64}$'),
  dep_ref_id text CONSTRAINT procedure_dependencies_ref_ck CHECK (char_length(dep_ref_id) BETWEEN 1 AND 64),
  range text CONSTRAINT procedure_dependencies_range_ck CHECK (char_length(range) BETWEEN 1 AND 64),
  created_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT procedure_dependencies_pkey PRIMARY KEY (tenant_id, version_id, kind, dep_key),
  CONSTRAINT procedure_dependencies_version_fk FOREIGN KEY (tenant_id, version_id)
    REFERENCES public.procedure_versions (tenant_id, id)
);
CREATE INDEX IF NOT EXISTS procedure_dependencies_dependents_idx
  ON public.procedure_dependencies (tenant_id, kind, dep_key, dep_version);

CREATE TABLE IF NOT EXISTS public.procedure_sources (
  tenant_id text NOT NULL CONSTRAINT procedure_sources_tenant_fk REFERENCES public.tenants (id),
  version_id text NOT NULL,
  source_id text NOT NULL CONSTRAINT procedure_sources_source_ck CHECK (source_id ~ '^src_[0-7][0-9A-HJKMNP-TV-Z]{25}$'),
  snapshot_id text NOT NULL CONSTRAINT procedure_sources_snapshot_ck CHECK (snapshot_id ~ '^snp_[0-7][0-9A-HJKMNP-TV-Z]{25}$'),
  source_version_label text CONSTRAINT procedure_sources_label_ck CHECK (char_length(source_version_label) BETWEEN 1 AND 64),
  clause_mappings jsonb NOT NULL CONSTRAINT procedure_sources_mappings_ck CHECK (jsonb_typeof(clause_mappings) = 'array'),
  ledger_counts jsonb NOT NULL CONSTRAINT procedure_sources_counts_ck CHECK (jsonb_typeof(ledger_counts) = 'object'),
  mapping_hash text NOT NULL CONSTRAINT procedure_sources_hash_ck CHECK (mapping_hash ~ '^sha256:[0-9a-f]{64}$'),
  created_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT procedure_sources_pkey PRIMARY KEY (tenant_id, version_id, snapshot_id),
  CONSTRAINT procedure_sources_version_fk FOREIGN KEY (tenant_id, version_id)
    REFERENCES public.procedure_versions (tenant_id, id)
);

CREATE TABLE IF NOT EXISTS public.procedure_reviews (
  id text NOT NULL CONSTRAINT procedure_reviews_id_ck CHECK (id ~ '^prv_[0-7][0-9A-HJKMNP-TV-Z]{25}$'),
  tenant_id text NOT NULL CONSTRAINT procedure_reviews_tenant_fk REFERENCES public.tenants (id),
  version_id text NOT NULL,
  reviewer_account_id text NOT NULL CONSTRAINT procedure_reviews_reviewer_ck
    CHECK (char_length(reviewer_account_id) BETWEEN 1 AND 128),
  requested_by text CONSTRAINT procedure_reviews_requested_by_ck
    CHECK (requested_by ~ '^(user|agent|app|job):' AND length(requested_by) <= 400),
  status text NOT NULL DEFAULT 'PENDING' CONSTRAINT procedure_reviews_status_ck
    CHECK (status IN ('PENDING', 'DECIDED', 'WITHDRAWN', 'SUPERSEDED')),
  candidate_hash text NOT NULL CONSTRAINT procedure_reviews_hash_ck CHECK (candidate_hash ~ '^sha256:[0-9a-f]{64}$'),
  annotations jsonb NOT NULL DEFAULT '[]'::jsonb CONSTRAINT procedure_reviews_annotations_ck
    CHECK (jsonb_typeof(annotations) = 'array' AND jsonb_array_length(annotations) <= 500),
  decision_approval_id text CONSTRAINT procedure_reviews_approval_ck
    CHECK (decision_approval_id ~ '^pap_[0-7][0-9A-HJKMNP-TV-Z]{25}$'),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  revision bigint NOT NULL DEFAULT 1 CONSTRAINT procedure_reviews_revision_ck CHECK (revision >= 1),
  CONSTRAINT procedure_reviews_pkey PRIMARY KEY (id),
  CONSTRAINT procedure_reviews_tenant_key UNIQUE (tenant_id, id),
  CONSTRAINT procedure_reviews_reviewer_key UNIQUE (version_id, reviewer_account_id),
  CONSTRAINT procedure_reviews_version_fk FOREIGN KEY (tenant_id, version_id)
    REFERENCES public.procedure_versions (tenant_id, id),
  CONSTRAINT procedure_reviews_decided_ck CHECK ((status = 'DECIDED') = (decision_approval_id IS NOT NULL))
);

CREATE TABLE IF NOT EXISTS public.procedure_approvals (
  id text NOT NULL CONSTRAINT procedure_approvals_id_ck CHECK (id ~ '^pap_[0-7][0-9A-HJKMNP-TV-Z]{25}$'),
  tenant_id text NOT NULL CONSTRAINT procedure_approvals_tenant_fk REFERENCES public.tenants (id),
  version_id text NOT NULL,
  review_id text NOT NULL,
  reviewer_account_id text NOT NULL CONSTRAINT procedure_approvals_reviewer_ck
    CHECK (char_length(reviewer_account_id) BETWEEN 1 AND 128),
  outcome text NOT NULL CONSTRAINT procedure_approvals_outcome_ck
    CHECK (outcome IN ('APPROVE', 'REJECT', 'REQUEST_CHANGES')),
  candidate_hash text NOT NULL CONSTRAINT procedure_approvals_hash_ck CHECK (candidate_hash ~ '^sha256:[0-9a-f]{64}$'),
  rationale text CONSTRAINT procedure_approvals_rationale_ck CHECK (char_length(rationale) <= 4000),
  independence text NOT NULL CONSTRAINT procedure_approvals_independence_ck
    CHECK (independence IN ('INDEPENDENT', 'CONTRIBUTOR')),
  counted boolean NOT NULL,
  reviewer_role_keys text[] NOT NULL DEFAULT '{}' CONSTRAINT procedure_approvals_roles_ck
    CHECK (cardinality(reviewer_role_keys) <= 50),
  authz_decision_id text NOT NULL CONSTRAINT procedure_approvals_authz_ck
    CHECK (char_length(authz_decision_id) BETWEEN 1 AND 64),
  authz_policy_version text NOT NULL CONSTRAINT procedure_approvals_policy_ck
    CHECK (char_length(authz_policy_version) BETWEEN 1 AND 64),
  decided_at timestamptz NOT NULL,
  CONSTRAINT procedure_approvals_pkey PRIMARY KEY (id),
  CONSTRAINT procedure_approvals_tenant_key UNIQUE (tenant_id, id),
  CONSTRAINT procedure_approvals_reviewer_key UNIQUE (version_id, reviewer_account_id),
  CONSTRAINT procedure_approvals_version_fk FOREIGN KEY (tenant_id, version_id)
    REFERENCES public.procedure_versions (tenant_id, id),
  CONSTRAINT procedure_approvals_review_fk FOREIGN KEY (tenant_id, review_id)
    REFERENCES public.procedure_reviews (tenant_id, id),
  -- A rejection or change request says why.
  CONSTRAINT procedure_approvals_rationale_required_ck CHECK (
    outcome = 'APPROVE' OR char_length(btrim(coalesce(rationale, ''))) > 0),
  -- Only an independent approval counts when it is an approval at all.
  CONSTRAINT procedure_approvals_counted_ck CHECK (NOT counted OR outcome = 'APPROVE')
);

-- ---------------------------------------------------------------------------------------------
-- Closes the references 0020 and the review/approval pair left open. Deferred: the candidate and
-- the draft / procedure pointers are written in the same transaction as the version.
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'procedures_latest_version_fk') THEN
    ALTER TABLE public.procedures ADD CONSTRAINT procedures_latest_version_fk
      FOREIGN KEY (tenant_id, latest_published_version_id)
      REFERENCES public.procedure_versions (tenant_id, id) DEFERRABLE INITIALLY DEFERRED;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'procedure_drafts_base_version_fk') THEN
    ALTER TABLE public.procedure_drafts ADD CONSTRAINT procedure_drafts_base_version_fk
      FOREIGN KEY (tenant_id, base_version_id)
      REFERENCES public.procedure_versions (tenant_id, id) DEFERRABLE INITIALLY DEFERRED;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'procedure_drafts_candidate_fk') THEN
    ALTER TABLE public.procedure_drafts ADD CONSTRAINT procedure_drafts_candidate_fk
      FOREIGN KEY (tenant_id, current_candidate_version_id)
      REFERENCES public.procedure_versions (tenant_id, id) DEFERRABLE INITIALLY DEFERRED;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'procedure_reviews_approval_fk') THEN
    ALTER TABLE public.procedure_reviews ADD CONSTRAINT procedure_reviews_approval_fk
      FOREIGN KEY (tenant_id, decision_approval_id)
      REFERENCES public.procedure_approvals (tenant_id, id) DEFERRABLE INITIALLY DEFERRED;
  END IF;
END
$$;

-- ---------------------------------------------------------------------------------------------
SELECT kernel.apply_tenant_rls('public.procedure_versions');
SELECT kernel.apply_tenant_rls('public.procedure_dependencies');
SELECT kernel.apply_tenant_rls('public.procedure_sources');
SELECT kernel.apply_tenant_rls('public.procedure_reviews');
SELECT kernel.apply_tenant_rls('public.procedure_approvals');

-- Versions: insert and read; UPDATE only on the lifecycle and publication columns; no DELETE.
REVOKE ALL ON public.procedure_versions, public.procedure_dependencies, public.procedure_sources,
  public.procedure_reviews, public.procedure_approvals FROM pos_app;
GRANT SELECT, INSERT ON public.procedure_versions TO pos_app;
GRANT UPDATE (state, effective_from, published_at, published_by, approvals_digest, test_evidence,
  coverage_ledger_digest, gate_results, artifact_manifest, artifact_hash, signature,
  signing_key_id, signature_status, returned_reason, approved_at, superseded_at,
  superseded_by_version_id, suspended_at, suspended_by, suspension_reason, suspension_severity,
  reinstated_at, reinstated_by, retired_at, retired_by, retirement_reason, integrity_status,
  integrity_checked_at, updated_at, revision) ON public.procedure_versions TO pos_app;
SELECT kernel.set_mutability('public.procedure_versions', 'I');

SELECT kernel.apply_insert_only('public.procedure_dependencies');
SELECT kernel.apply_insert_only('public.procedure_sources');
SELECT kernel.apply_insert_only('public.procedure_approvals');

GRANT SELECT, INSERT ON public.procedure_reviews TO pos_app;
GRANT UPDATE (status, annotations, decision_approval_id, updated_at, revision)
  ON public.procedure_reviews TO pos_app;
SELECT kernel.set_mutability('public.procedure_reviews', 'M');
