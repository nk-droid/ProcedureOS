-- 0031_extraction_runs
-- AI drafter runs (S07 design §3.1, trimmed by the judge-path plan §4 B2–B4): one row per drafting
-- run of a source snapshot into a procedure draft, with its passes, clause coverage, review items,
-- remaining diagnostics, fallback reason, tokens and latency (class M). Runs are queued by
-- `startProcedureDrafting` and advanced by the worker's `extraction.run-drafting` job; a run in a
-- terminal status never changes again (trigger, SQLSTATE P0901). `extraction_ai_usage` counts the
-- model calls of each tenant per UTC day for POS_AI_DAILY_CALL_CAP (class M). No clause text and
-- no prompt or reply is stored. pos_app never deletes. Idempotent DDL only.

SET LOCAL lock_timeout = '5s';
SET LOCAL statement_timeout = '5min';

CREATE SCHEMA IF NOT EXISTS extraction;
GRANT USAGE ON SCHEMA extraction TO pos_app;

-- ---------------------------------------------------------------------------------------------
-- extraction_runs (M)
CREATE TABLE IF NOT EXISTS public.extraction_runs (
  id text NOT NULL
    CONSTRAINT extraction_runs_id_ck CHECK (id ~ '^exr_[0-7][0-9A-HJKMNP-TV-Z]{25}$'),
  tenant_id text NOT NULL CONSTRAINT extraction_runs_tenant_fk REFERENCES public.tenants (id),
  source_id text NOT NULL
    CONSTRAINT extraction_runs_source_ck CHECK (source_id ~ '^src_[0-7][0-9A-HJKMNP-TV-Z]{25}$'),
  snapshot_id text NOT NULL
    CONSTRAINT extraction_runs_snapshot_ck CHECK (snapshot_id ~ '^snp_[0-7][0-9A-HJKMNP-TV-Z]{25}$'),
  base_snapshot_id text CONSTRAINT extraction_runs_base_snapshot_ck
    CHECK (base_snapshot_id ~ '^snp_[0-7][0-9A-HJKMNP-TV-Z]{25}$'),
  procedure_id text NOT NULL
    CONSTRAINT extraction_runs_procedure_ck CHECK (procedure_id ~ '^prc_[0-7][0-9A-HJKMNP-TV-Z]{25}$'),
  base_version_id text CONSTRAINT extraction_runs_base_version_ck
    CHECK (base_version_id ~ '^pv_[0-7][0-9A-HJKMNP-TV-Z]{25}$'),
  requested_mode text NOT NULL
    CONSTRAINT extraction_runs_requested_mode_ck CHECK (requested_mode IN ('AI', 'SKELETON')),
  mode text NOT NULL CONSTRAINT extraction_runs_mode_ck CHECK (mode IN ('AI', 'SKELETON')),
  kind text NOT NULL CONSTRAINT extraction_runs_kind_ck CHECK (kind IN ('FULL', 'PATCH')),
  status text NOT NULL CONSTRAINT extraction_runs_status_ck
    CHECK (status IN ('QUEUED', 'RUNNING', 'SUCCEEDED', 'FAILED')),
  stage text NOT NULL CONSTRAINT extraction_runs_stage_ck CHECK (stage IN (
    'QUEUED', 'PREPARING', 'PASS_OUTLINE', 'PASS_RULES', 'GROUNDING', 'ASSEMBLING', 'COMPILING',
    'REPAIRING', 'SAVING', 'DONE')),
  fallback_reason text CONSTRAINT extraction_runs_fallback_ck CHECK (fallback_reason IN (
    'REQUESTED', 'AI_NOT_CONFIGURED', 'DAILY_CAP_REACHED', 'PROVIDER_FAILED', 'OUTPUT_REJECTED',
    'DEADLINE_EXCEEDED')),
  passes jsonb NOT NULL DEFAULT '[]'
    CONSTRAINT extraction_runs_passes_ck CHECK (jsonb_typeof(passes) = 'array'),
  coverage jsonb NOT NULL DEFAULT '{"total": 0, "covered": [], "uncovered": []}'
    CONSTRAINT extraction_runs_coverage_ck CHECK (jsonb_typeof(coverage) = 'object'),
  review_items jsonb NOT NULL DEFAULT '[]'
    CONSTRAINT extraction_runs_review_items_ck CHECK (jsonb_typeof(review_items) = 'array'),
  diagnostics jsonb NOT NULL DEFAULT '{"errors": 0, "warnings": 0, "remaining": []}'
    CONSTRAINT extraction_runs_diagnostics_ck CHECK (jsonb_typeof(diagnostics) = 'object'),
  counts jsonb NOT NULL DEFAULT '{}'
    CONSTRAINT extraction_runs_counts_ck CHECK (jsonb_typeof(counts) = 'object'),
  provider jsonb CONSTRAINT extraction_runs_provider_ck CHECK (jsonb_typeof(provider) = 'object'),
  prompt_hashes jsonb NOT NULL DEFAULT '{}'
    CONSTRAINT extraction_runs_prompt_hashes_ck CHECK (jsonb_typeof(prompt_hashes) = 'object'),
  input_digest text
    CONSTRAINT extraction_runs_input_digest_ck CHECK (input_digest ~ '^sha256:[0-9a-f]{64}$'),
  draft_id text
    CONSTRAINT extraction_runs_draft_ck CHECK (draft_id ~ '^drf_[0-7][0-9A-HJKMNP-TV-Z]{25}$'),
  error jsonb CONSTRAINT extraction_runs_error_ck CHECK (jsonb_typeof(error) = 'object'),
  latency_ms integer CONSTRAINT extraction_runs_latency_ck CHECK (latency_ms >= 0),
  -- The requester: the job saves the draft as this account (separation of duties unchanged).
  requested_by text NOT NULL
    CONSTRAINT extraction_runs_requested_by_ck CHECK (length(requested_by) BETWEEN 1 AND 128),
  correlation_id text NOT NULL
    CONSTRAINT extraction_runs_correlation_ck CHECK (length(correlation_id) BETWEEN 1 AND 64),
  data_origin text NOT NULL DEFAULT 'LIVE' CONSTRAINT extraction_runs_data_origin_ck
    CHECK (data_origin IN ('LIVE', 'SYNTHETIC', 'SANDBOX', 'RETROSPECTIVE')),
  namespace text CONSTRAINT extraction_runs_namespace_ck CHECK (length(namespace) <= 64),
  revision integer NOT NULL DEFAULT 1 CONSTRAINT extraction_runs_revision_ck CHECK (revision >= 1),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  started_at timestamptz,
  completed_at timestamptz,
  CONSTRAINT extraction_runs_pk PRIMARY KEY (id),
  CONSTRAINT extraction_runs_tenant_id_uq UNIQUE (tenant_id, id),
  CONSTRAINT extraction_runs_patch_ck CHECK (
    (kind = 'PATCH') = (base_version_id IS NOT NULL AND base_snapshot_id IS NOT NULL)),
  CONSTRAINT extraction_runs_terminal_ck CHECK (
    status NOT IN ('SUCCEEDED', 'FAILED') OR completed_at IS NOT NULL),
  CONSTRAINT extraction_runs_fallback_mode_ck CHECK (
    fallback_reason IS NULL OR mode = 'SKELETON')
);

CREATE INDEX IF NOT EXISTS extraction_runs_source_idx
  ON public.extraction_runs (tenant_id, source_id, created_at DESC);
CREATE INDEX IF NOT EXISTS extraction_runs_procedure_idx
  ON public.extraction_runs (tenant_id, procedure_id, created_at DESC);
CREATE INDEX IF NOT EXISTS extraction_runs_draft_idx
  ON public.extraction_runs (tenant_id, draft_id) WHERE draft_id IS NOT NULL;
-- One active run per procedure, snapshot and requested mode (S07-DR-005 dedupe).
CREATE UNIQUE INDEX IF NOT EXISTS extraction_runs_active_uq
  ON public.extraction_runs (tenant_id, procedure_id, snapshot_id, requested_mode)
  WHERE status IN ('QUEUED', 'RUNNING');

-- A terminal run is a record: it never changes again.
CREATE OR REPLACE FUNCTION extraction.runs_guard() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION USING ERRCODE = 'P0901', MESSAGE = 'VERSION_IMMUTABLE',
      DETAIL = format('extraction run %s is never deleted', OLD.id);
  END IF;
  IF OLD.status IN ('SUCCEEDED', 'FAILED') THEN
    RAISE EXCEPTION USING ERRCODE = 'P0901', MESSAGE = 'VERSION_IMMUTABLE',
      DETAIL = format('extraction run %s is %s', OLD.id, OLD.status);
  END IF;
  IF NEW.id IS DISTINCT FROM OLD.id OR NEW.tenant_id IS DISTINCT FROM OLD.tenant_id
     OR NEW.requested_by IS DISTINCT FROM OLD.requested_by
     OR NEW.created_at IS DISTINCT FROM OLD.created_at THEN
    RAISE EXCEPTION USING ERRCODE = 'P0901', MESSAGE = 'VERSION_IMMUTABLE',
      DETAIL = format('extraction run %s keeps its identity', OLD.id);
  END IF;
  RETURN NEW;
END
$$;

SELECT kernel.ensure_trigger('public.extraction_runs', 'extraction_runs_guard',
  'BEFORE UPDATE OR DELETE ON $table FOR EACH ROW EXECUTE FUNCTION extraction.runs_guard()');

-- ---------------------------------------------------------------------------------------------
-- extraction_ai_usage (M): model calls per tenant and UTC day, reserved before each call.
CREATE TABLE IF NOT EXISTS public.extraction_ai_usage (
  tenant_id text NOT NULL CONSTRAINT extraction_ai_usage_tenant_fk REFERENCES public.tenants (id),
  usage_date date NOT NULL,
  calls integer NOT NULL DEFAULT 0 CONSTRAINT extraction_ai_usage_calls_ck CHECK (calls >= 0),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT extraction_ai_usage_pk PRIMARY KEY (tenant_id, usage_date)
);

-- ---------------------------------------------------------------------------------------------
-- RLS and grants: both mutable without DELETE (D-04).
SELECT kernel.apply_tenant_rls('public.extraction_runs');
SELECT kernel.apply_tenant_rls('public.extraction_ai_usage');

SELECT kernel.apply_mutable('public.extraction_runs');
SELECT kernel.apply_mutable('public.extraction_ai_usage');
