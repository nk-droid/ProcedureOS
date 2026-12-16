-- 0020_procedure_core
-- Procedure catalog, drafts and retained draft revisions (S09 design §3.1–3.3; S09-DR-001, 010,
-- 015, 016). References are composite (tenant_id, id), so a row cannot point at another tenant's
-- procedure or draft. The foreign keys from `procedures.latest_published_version_id` and
-- `procedure_drafts.base_version_id` to `procedure_versions` are added by 0021, which creates that
-- table. pos_app never deletes; revisions are insert-only. Idempotent DDL only.

SET LOCAL lock_timeout = '5s';
SET LOCAL statement_timeout = '5min';

-- Trigram search on procedure names (S09 design §3.1).
CREATE EXTENSION IF NOT EXISTS pg_trgm;

CREATE SCHEMA IF NOT EXISTS procedure_fn;
GRANT USAGE ON SCHEMA procedure_fn TO pos_app;

-- The key is the procedure's identity across versions and never changes (S09-DR-001).
CREATE OR REPLACE FUNCTION procedure_fn.reject_key_change() RETURNS trigger
LANGUAGE plpgsql SECURITY INVOKER SET search_path = pg_catalog AS $$
BEGIN
  IF NEW.key IS DISTINCT FROM OLD.key THEN
    RAISE EXCEPTION USING ERRCODE = 'P0001', MESSAGE = 'POS_PROCEDURE_KEY_IMMUTABLE',
      DETAIL = format('procedures.key of %s cannot change', OLD.id);
  END IF;
  RETURN NEW;
END
$$;

-- ---------------------------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.procedures (
  id text NOT NULL CONSTRAINT procedures_id_ck CHECK (id ~ '^prc_[0-7][0-9A-HJKMNP-TV-Z]{25}$'),
  tenant_id text NOT NULL CONSTRAINT procedures_tenant_fk REFERENCES public.tenants (id),
  key text NOT NULL CONSTRAINT procedures_key_ck CHECK (
    key ~ '^[a-z][a-z0-9-]*(\.[a-z][a-z0-9-]*){0,7}$' AND length(key) <= 128),
  name text NOT NULL CONSTRAINT procedures_name_ck CHECK (char_length(name) BETWEEN 1 AND 200),
  description text CONSTRAINT procedures_description_ck CHECK (char_length(description) <= 4000),
  domain text CONSTRAINT procedures_domain_ck CHECK (domain ~ '^[a-z][a-z0-9-]{0,63}$'),
  process_area text CONSTRAINT procedures_process_area_ck CHECK (char_length(process_area) BETWEEN 1 AND 100),
  department text CONSTRAINT procedures_department_ck CHECK (char_length(department) BETWEEN 1 AND 100),
  criticality text NOT NULL DEFAULT 'STANDARD' CONSTRAINT procedures_criticality_ck
    CHECK (criticality IN ('LOW', 'STANDARD', 'HIGH', 'CRITICAL')),
  owner_account_id text NOT NULL CONSTRAINT procedures_owner_ck
    CHECK (char_length(owner_account_id) BETWEEN 1 AND 128),
  status text NOT NULL DEFAULT 'ACTIVE' CONSTRAINT procedures_status_ck CHECK (status IN ('ACTIVE', 'ARCHIVED')),
  template_ref text CONSTRAINT procedures_template_ref_ck
    CHECK (template_ref ~ '^template:[a-z][a-z0-9.-]*@[0-9]+\.[0-9]+\.[0-9]+$' AND length(template_ref) <= 200),
  policy_overrides jsonb NOT NULL DEFAULT '{}'::jsonb CONSTRAINT procedures_policy_overrides_ck
    CHECK (jsonb_typeof(policy_overrides) = 'object' AND octet_length(policy_overrides::text) <= 8192),
  -- Denormalized pointer, maintained in the publication transaction; never used for selection
  -- (S09-DR-006). Its foreign key is added by 0021.
  latest_published_version_id text CONSTRAINT procedures_latest_version_ck
    CHECK (latest_published_version_id ~ '^pv_[0-7][0-9A-HJKMNP-TV-Z]{25}$'),
  latest_published_semver text CONSTRAINT procedures_latest_semver_ck
    CHECK (latest_published_semver ~ '^(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)$'),
  data_origin text NOT NULL DEFAULT 'LIVE' CONSTRAINT procedures_data_origin_ck
    CHECK (data_origin IN ('LIVE', 'SYNTHETIC', 'SANDBOX', 'RETROSPECTIVE')),
  namespace text CONSTRAINT procedures_namespace_ck CHECK (namespace ~ '^demo:[a-z0-9-]{1,40}$'),
  created_by text NOT NULL CONSTRAINT procedures_created_by_ck
    CHECK (created_by ~ '^(user|agent|app|job):' AND length(created_by) <= 400),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  revision bigint NOT NULL DEFAULT 1 CONSTRAINT procedures_revision_ck CHECK (revision >= 1),
  CONSTRAINT procedures_pkey PRIMARY KEY (id),
  CONSTRAINT procedures_key_key UNIQUE (tenant_id, key),
  CONSTRAINT procedures_tenant_key UNIQUE (tenant_id, id),
  CONSTRAINT procedures_latest_pair_ck CHECK (
    (latest_published_version_id IS NULL) = (latest_published_semver IS NULL))
);

CREATE INDEX IF NOT EXISTS procedures_status_name_idx ON public.procedures (tenant_id, status, name);
CREATE INDEX IF NOT EXISTS procedures_owner_idx ON public.procedures (tenant_id, owner_account_id);
CREATE INDEX IF NOT EXISTS procedures_name_trgm_idx ON public.procedures USING gin (name gin_trgm_ops);

SELECT kernel.ensure_trigger('public.procedures', 'procedures_key_immutable',
  'BEFORE UPDATE ON $table FOR EACH ROW EXECUTE FUNCTION procedure_fn.reject_key_change()');

-- ---------------------------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.procedure_drafts (
  id text NOT NULL CONSTRAINT procedure_drafts_id_ck CHECK (id ~ '^drf_[0-7][0-9A-HJKMNP-TV-Z]{25}$'),
  tenant_id text NOT NULL CONSTRAINT procedure_drafts_tenant_fk REFERENCES public.tenants (id),
  procedure_id text NOT NULL,
  status text NOT NULL DEFAULT 'OPEN' CONSTRAINT procedure_drafts_status_ck
    CHECK (status IN ('OPEN', 'LOCKED_IN_REVIEW', 'CLOSED_PUBLISHED', 'ABANDONED')),
  origin text NOT NULL CONSTRAINT procedure_drafts_origin_ck CHECK (origin IN (
    'MANUAL', 'TEMPLATE', 'EXTRACTION', 'CHANGE_REVIEW', 'NEW_VERSION', 'AGENT_DRAFT', 'IMPORT')),
  origin_ref text CONSTRAINT procedure_drafts_origin_ref_ck CHECK (char_length(origin_ref) BETWEEN 1 AND 64),
  -- Version this draft evolves; its foreign key is added by 0021.
  base_version_id text CONSTRAINT procedure_drafts_base_version_ck
    CHECK (base_version_id ~ '^pv_[0-7][0-9A-HJKMNP-TV-Z]{25}$'),
  -- PDL JSON stored verbatim, unknown fields preserved (S09-DR-010).
  document jsonb NOT NULL CONSTRAINT procedure_drafts_document_ck CHECK (
    jsonb_typeof(document) = 'object' AND octet_length(document::text) <= 2097152),
  document_hash text NOT NULL CONSTRAINT procedure_drafts_document_hash_ck
    CHECK (document_hash ~ '^sha256:[0-9a-f]{64}$'),
  yaml_text text CONSTRAINT procedure_drafts_yaml_ck CHECK (octet_length(yaml_text) <= 2097152),
  yaml_valid boolean NOT NULL DEFAULT true,
  schema_version text NOT NULL CONSTRAINT procedure_drafts_schema_version_ck
    CHECK (char_length(schema_version) BETWEEN 1 AND 32),
  node_count integer NOT NULL DEFAULT 0 CONSTRAINT procedure_drafts_node_count_ck
    CHECK (node_count BETWEEN 0 AND 1000),
  last_compilation_id text CONSTRAINT procedure_drafts_compilation_ck
    CHECK (last_compilation_id ~ '^cmp_[0-7][0-9A-HJKMNP-TV-Z]{25}$'),
  last_compilation_hash text CONSTRAINT procedure_drafts_compilation_hash_ck
    CHECK (last_compilation_hash ~ '^sha256:[0-9a-f]{64}$'),
  last_compilation_error_count integer CONSTRAINT procedure_drafts_error_count_ck
    CHECK (last_compilation_error_count >= 0),
  contributors jsonb NOT NULL DEFAULT '[]'::jsonb CONSTRAINT procedure_drafts_contributors_ck
    CHECK (jsonb_typeof(contributors) = 'array' AND jsonb_array_length(contributors) <= 200),
  source_snapshot_ids text[] NOT NULL DEFAULT '{}'
    CONSTRAINT procedure_drafts_snapshots_ck CHECK (cardinality(source_snapshot_ids) <= 100),
  -- Set while the draft is LOCKED_IN_REVIEW; the candidate is a `procedure_versions` row.
  current_candidate_version_id text CONSTRAINT procedure_drafts_candidate_ck
    CHECK (current_candidate_version_id ~ '^pv_[0-7][0-9A-HJKMNP-TV-Z]{25}$'),
  last_saved_by text NOT NULL CONSTRAINT procedure_drafts_saved_by_ck
    CHECK (last_saved_by ~ '^(user|agent|app|job):' AND length(last_saved_by) <= 400),
  last_save_kind text NOT NULL CONSTRAINT procedure_drafts_save_kind_ck
    CHECK (last_save_kind IN ('AUTOSAVE', 'EXPLICIT', 'CHECKPOINT', 'MERGE', 'RECOVERY', 'SYSTEM')),
  last_idempotency_key text CONSTRAINT procedure_drafts_idem_ck CHECK (char_length(last_idempotency_key) <= 128),
  data_origin text NOT NULL DEFAULT 'LIVE' CONSTRAINT procedure_drafts_data_origin_ck
    CHECK (data_origin IN ('LIVE', 'SYNTHETIC', 'SANDBOX', 'RETROSPECTIVE')),
  namespace text CONSTRAINT procedure_drafts_namespace_ck CHECK (namespace ~ '^demo:[a-z0-9-]{1,40}$'),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  revision bigint NOT NULL DEFAULT 1 CONSTRAINT procedure_drafts_revision_ck CHECK (revision >= 1),
  CONSTRAINT procedure_drafts_pkey PRIMARY KEY (id),
  CONSTRAINT procedure_drafts_tenant_key UNIQUE (tenant_id, id),
  CONSTRAINT procedure_drafts_procedure_fk FOREIGN KEY (tenant_id, procedure_id)
    REFERENCES public.procedures (tenant_id, id),
  CONSTRAINT procedure_drafts_candidate_status_ck CHECK (
    current_candidate_version_id IS NULL OR status IN ('LOCKED_IN_REVIEW', 'CLOSED_PUBLISHED'))
);

CREATE INDEX IF NOT EXISTS procedure_drafts_procedure_idx
  ON public.procedure_drafts (tenant_id, procedure_id, status);
-- Backs the five-open-drafts limit, checked in the handler under the procedure row lock.
CREATE INDEX IF NOT EXISTS procedure_drafts_open_idx
  ON public.procedure_drafts (tenant_id, procedure_id) WHERE status = 'OPEN';

-- ---------------------------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.procedure_draft_revisions (
  id text NOT NULL CONSTRAINT procedure_draft_revisions_id_ck CHECK (id ~ '^drv_[0-7][0-9A-HJKMNP-TV-Z]{25}$'),
  tenant_id text NOT NULL CONSTRAINT procedure_draft_revisions_tenant_fk REFERENCES public.tenants (id),
  draft_id text NOT NULL,
  draft_revision bigint NOT NULL CONSTRAINT procedure_draft_revisions_revision_ck CHECK (draft_revision >= 1),
  kind text NOT NULL CONSTRAINT procedure_draft_revisions_kind_ck
    CHECK (kind IN ('EXPLICIT', 'CHECKPOINT', 'MERGE', 'RECOVERY', 'SYSTEM', 'SUBMISSION')),
  document jsonb NOT NULL CONSTRAINT procedure_draft_revisions_document_ck CHECK (
    jsonb_typeof(document) = 'object' AND octet_length(document::text) <= 2097152),
  document_hash text NOT NULL CONSTRAINT procedure_draft_revisions_hash_ck
    CHECK (document_hash ~ '^sha256:[0-9a-f]{64}$'),
  yaml_text text CONSTRAINT procedure_draft_revisions_yaml_ck CHECK (octet_length(yaml_text) <= 2097152),
  saved_by text NOT NULL CONSTRAINT procedure_draft_revisions_saved_by_ck
    CHECK (saved_by ~ '^(user|agent|app|job):' AND length(saved_by) <= 400),
  edit_session_id text CONSTRAINT procedure_draft_revisions_session_ck CHECK (char_length(edit_session_id) BETWEEN 1 AND 64),
  created_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT procedure_draft_revisions_pkey PRIMARY KEY (id),
  CONSTRAINT procedure_draft_revisions_draft_revision_key UNIQUE (draft_id, draft_revision),
  CONSTRAINT procedure_draft_revisions_draft_fk FOREIGN KEY (tenant_id, draft_id)
    REFERENCES public.procedure_drafts (tenant_id, id)
);

-- ---------------------------------------------------------------------------------------------
SELECT kernel.apply_tenant_rls('public.procedures');
SELECT kernel.apply_tenant_rls('public.procedure_drafts');
SELECT kernel.apply_tenant_rls('public.procedure_draft_revisions');

-- Grants (class M, no DELETE). Identity, key and provenance columns are never updated.
REVOKE ALL ON public.procedures, public.procedure_drafts, public.procedure_draft_revisions
  FROM pos_app;
GRANT SELECT, INSERT ON public.procedures, public.procedure_drafts TO pos_app;
GRANT UPDATE (name, description, domain, process_area, department, criticality, owner_account_id,
  status, policy_overrides, latest_published_version_id, latest_published_semver, updated_at,
  revision) ON public.procedures TO pos_app;
GRANT UPDATE (status, base_version_id, document, document_hash, yaml_text, yaml_valid,
  schema_version, node_count, last_compilation_id, last_compilation_hash,
  last_compilation_error_count, contributors, source_snapshot_ids, current_candidate_version_id,
  last_saved_by, last_save_kind, last_idempotency_key, updated_at, revision)
  ON public.procedure_drafts TO pos_app;
SELECT kernel.set_mutability('public.procedures', 'M');
SELECT kernel.set_mutability('public.procedure_drafts', 'M');

-- Class I: draft revisions are written once and thinned only by the retention job (R2).
SELECT kernel.apply_insert_only('public.procedure_draft_revisions');
