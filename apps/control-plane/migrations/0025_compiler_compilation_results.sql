-- 0028_compiler_compilation_results.sql — owner S06 (T06-033 folded into T06-036, R1 demo cut).
-- One row per compilation (S06 design §3.1): insert-only (class I), tenant RLS, deduplicated per
-- tenant on `dedupe_key`. R1 cut: no signature, lockfile, suppressions or retention columns, and
-- `procedure_id`/`draft_id` are nullable because S09's compiler port compiles a bare document.
SET LOCAL lock_timeout = '5s';
SET LOCAL statement_timeout = '5min';

CREATE TABLE IF NOT EXISTS public.compilation_results (
  id text NOT NULL
    CONSTRAINT compilation_results_id_ck CHECK (id ~ '^cmp_[0-7][0-9A-HJKMNP-TV-Z]{25}$'),
  tenant_id text NOT NULL
    CONSTRAINT compilation_results_tenant_fk REFERENCES public.tenants (id),
  procedure_id text
    CONSTRAINT compilation_results_procedure_ck CHECK (procedure_id ~ '^prc_[0-7][0-9A-HJKMNP-TV-Z]{25}$'),
  draft_id text
    CONSTRAINT compilation_results_draft_ck CHECK (draft_id ~ '^drf_[0-7][0-9A-HJKMNP-TV-Z]{25}$'),
  draft_revision bigint
    CONSTRAINT compilation_results_draft_revision_ck CHECK (draft_revision >= 1),
  purpose text NOT NULL
    CONSTRAINT compilation_results_purpose_ck
      CHECK (purpose IN ('DRAFT', 'PUBLICATION', 'TEST', 'EXTRACTION_CANDIDATE')),
  status text NOT NULL
    CONSTRAINT compilation_results_status_ck CHECK (status IN ('SUCCEEDED', 'FAILED')),
  compiler_version text NOT NULL
    CONSTRAINT compilation_results_compiler_version_ck CHECK (length(compiler_version) BETWEEN 1 AND 32),
  ir_version text,
  options jsonb NOT NULL
    CONSTRAINT compilation_results_options_ck CHECK (jsonb_typeof(options) = 'object'),
  options_hash text NOT NULL
    CONSTRAINT compilation_results_options_hash_ck CHECK (options_hash ~ '^sha256:[0-9a-f]{64}$'),
  source_hash text
    CONSTRAINT compilation_results_source_hash_ck CHECK (source_hash ~ '^sha256:[0-9a-f]{64}$'),
  semantic_hash text
    CONSTRAINT compilation_results_semantic_hash_ck CHECK (semantic_hash ~ '^sha256:[0-9a-f]{64}$'),
  ir_hash text
    CONSTRAINT compilation_results_ir_hash_ck CHECK (ir_hash ~ '^sha256:[0-9a-f]{64}$'),
  artifact_hash text
    CONSTRAINT compilation_results_artifact_hash_ck CHECK (artifact_hash ~ '^sha256:[0-9a-f]{64}$'),
  error_count integer NOT NULL DEFAULT 0 CONSTRAINT compilation_results_errors_ck CHECK (error_count >= 0),
  warning_count integer NOT NULL DEFAULT 0 CONSTRAINT compilation_results_warnings_ck CHECK (warning_count >= 0),
  info_count integer NOT NULL DEFAULT 0 CONSTRAINT compilation_results_infos_ck CHECK (info_count >= 0),
  hint_count integer NOT NULL DEFAULT 0 CONSTRAINT compilation_results_hints_ck CHECK (hint_count >= 0),
  diagnostics jsonb NOT NULL DEFAULT '[]'::jsonb
    CONSTRAINT compilation_results_diagnostics_ck CHECK (jsonb_typeof(diagnostics) = 'array'),
  diagnostics_total integer NOT NULL
    CONSTRAINT compilation_results_diagnostics_total_ck CHECK (diagnostics_total >= 0),
  diagnostics_truncated boolean NOT NULL DEFAULT false,
  ir jsonb CONSTRAINT compilation_results_ir_ck CHECK (jsonb_typeof(ir) = 'object'),
  resolved_dependencies jsonb NOT NULL DEFAULT '[]'::jsonb
    CONSTRAINT compilation_results_dependencies_ck CHECK (jsonb_typeof(resolved_dependencies) = 'array'),
  analysis_summary jsonb NOT NULL
    CONSTRAINT compilation_results_summary_ck CHECK (jsonb_typeof(analysis_summary) = 'object'),
  metrics jsonb NOT NULL
    CONSTRAINT compilation_results_metrics_ck CHECK (jsonb_typeof(metrics) = 'object'),
  data_origin text NOT NULL DEFAULT 'LIVE'
    CONSTRAINT compilation_results_origin_ck CHECK (data_origin IN ('LIVE', 'SYNTHETIC', 'SANDBOX', 'RETROSPECTIVE')),
  namespace text,
  dedupe_key text NOT NULL
    CONSTRAINT compilation_results_dedupe_ck CHECK (dedupe_key ~ '^sha256:[0-9a-f]{64}$'),
  created_by text NOT NULL
    CONSTRAINT compilation_results_created_by_ck
      CHECK (created_by ~ '^(user|agent|app|job):' AND length(created_by) <= 400),
  created_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT compilation_results_pkey PRIMARY KEY (id),
  CONSTRAINT compilation_results_tenant_key UNIQUE (tenant_id, id),
  CONSTRAINT compilation_results_dedupe_key UNIQUE (tenant_id, dedupe_key),
  CONSTRAINT compilation_results_succeeded_ck CHECK (
    (status = 'SUCCEEDED') = (ir IS NOT NULL AND ir_hash IS NOT NULL AND semantic_hash IS NOT NULL
      AND artifact_hash IS NOT NULL AND ir_version IS NOT NULL)),
  CONSTRAINT compilation_results_errors_status_ck CHECK ((error_count = 0) = (status = 'SUCCEEDED')),
  CONSTRAINT compilation_results_draft_pair_ck CHECK ((draft_id IS NULL) = (draft_revision IS NULL))
);

CREATE INDEX IF NOT EXISTS ix_cmp_draft
  ON public.compilation_results (tenant_id, draft_id, created_at DESC) WHERE draft_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS ix_cmp_procedure
  ON public.compilation_results (tenant_id, procedure_id, created_at DESC) WHERE procedure_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS ix_cmp_ir_hash
  ON public.compilation_results (tenant_id, ir_hash) WHERE ir_hash IS NOT NULL;

SELECT kernel.apply_tenant_rls('public.compilation_results');
REVOKE ALL ON public.compilation_results FROM pos_app;
SELECT kernel.apply_insert_only('public.compilation_results');
