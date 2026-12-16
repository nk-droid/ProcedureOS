-- 0023_context_store
-- The context store (S05 design §3.5 – 3.11; CTX-001, -008, -009; S05-DR-130, -174): observed
-- objects and edges, immutable snapshots with per-source coverage and per-field facts, background
-- refresh jobs and the Teamwork Graph query registry. Snapshots, their sources and their facts are
-- insert-only (class I); objects, edges, jobs and the registry update named columns only (class M).
-- The CHECKs repeat what a stored row must never break: a checkpoint exactly for CHECKPOINT
-- snapshots, SANDBOX_USER exactly for sandbox ones, the app principal only for background refresh
-- (D-11), no completeness from a DISCOVERY adapter (S05-DR-096), no claim of an atomic external lock
-- (S05-DR-113). Snapshot self-references (previous, reused_from) point at earlier rows of the same
-- tenant. Idempotent DDL only.

SET LOCAL lock_timeout = '5s';
SET LOCAL statement_timeout = '5min';

-- Every element of values is in allowed; an empty array passes.
CREATE OR REPLACE FUNCTION context.all_in(vals text[], allowed text[]) RETURNS boolean
LANGUAGE sql IMMUTABLE STRICT SECURITY INVOKER SET search_path = pg_catalog AS $$
  SELECT vals <@ allowed
$$;

-- ---------------------------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.context_objects (
  id text NOT NULL CONSTRAINT context_objects_id_ck CHECK (id ~ '^cob_[0-7][0-9A-HJKMNP-TV-Z]{25}$'),
  tenant_id text NOT NULL CONSTRAINT context_objects_tenant_fk REFERENCES public.tenants (id),
  -- S05-DR-002; the module validates the full grammar.
  canonical_key text NOT NULL
    CONSTRAINT context_objects_key_ck CHECK (
      canonical_key ~ '^(jira|confluence|atlassian|graph|pos|canonical):' AND length(canonical_key) <= 512),
  source_system text NOT NULL
    CONSTRAINT context_objects_system_ck CHECK (
      source_system IN ('JIRA', 'CONFLUENCE', 'TEAMWORK_GRAPH', 'PROCEDUREOS', 'EXTERNAL')),
  object_type text NOT NULL
    CONSTRAINT context_objects_type_ck CHECK (object_type IN ('JIRA_ISSUE', 'JIRA_PROJECT',
      'CONFLUENCE_PAGE', 'CONFLUENCE_SPACE', 'ATLASSIAN_USER', 'ATLASSIAN_TEAM', 'PROCEDURE_VERSION',
      'EXECUTION', 'QUALIFICATION_SCOPE', 'CANONICAL_SUBJECT', 'GRAPH_ENTITY')),
  source_object_id text NOT NULL
    CONSTRAINT context_objects_source_id_ck CHECK (char_length(source_object_id) BETWEEN 1 AND 512),
  -- CONFIDENTIAL: reveals the project and that the record exists.
  display_key text CONSTRAINT context_objects_display_key_ck CHECK (char_length(display_key) <= 255),
  canonical_url text CONSTRAINT context_objects_url_ck CHECK (char_length(canonical_url) <= 2048),
  -- CONFIDENTIAL cache, nulled at title_expires_at; never copied into snapshots or events.
  title text CONSTRAINT context_objects_title_ck CHECK (char_length(title) <= 1024),
  title_expires_at timestamptz,
  source_version text CONSTRAINT context_objects_version_ck CHECK (char_length(source_version) <= 64),
  verification_status text NOT NULL DEFAULT 'DISCOVERED_UNVERIFIED'
    CONSTRAINT context_objects_verification_ck CHECK (verification_status IN (
      'VERIFIED_BY_AUTHORITATIVE_SOURCE', 'DISCOVERED_UNVERIFIED', 'HUMAN_ASSERTED', 'NOT_VERIFIABLE')),
  last_access_context text NOT NULL
    CONSTRAINT context_objects_access_ck CHECK (
      last_access_context IN ('INVOKING_USER', 'APP_SERVICE_PRINCIPAL', 'SANDBOX_USER')),
  last_retrieved_at timestamptz NOT NULL,
  freshness_state text NOT NULL DEFAULT 'FRESH'
    CONSTRAINT context_objects_freshness_ck CHECK (
      freshness_state IN ('FRESH', 'STALE_SOURCE_CHANGED', 'STALE_AGE', 'UNKNOWN')),
  stale_reason text CONSTRAINT context_objects_stale_reason_ck CHECK (char_length(stale_reason) <= 64),
  stale_since timestamptz,
  last_stale_event_id text
    CONSTRAINT context_objects_stale_event_ck CHECK (char_length(last_stale_event_id) <= 64),
  data_origin text NOT NULL DEFAULT 'LIVE'
    CONSTRAINT context_objects_data_origin_ck CHECK (
      data_origin IN ('LIVE', 'SYNTHETIC', 'SANDBOX', 'RETROSPECTIVE')),
  namespace text CONSTRAINT context_objects_namespace_ck CHECK (namespace ~ '^demo:[a-z0-9-]{1,40}$'),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT context_objects_pkey PRIMARY KEY (id),
  CONSTRAINT context_objects_tenant_key UNIQUE (tenant_id, id),
  CONSTRAINT context_objects_canonical_key UNIQUE (tenant_id, canonical_key),
  -- A stale object says why and since when; a fresh one does neither.
  CONSTRAINT context_objects_stale_ck CHECK (
    (freshness_state IN ('STALE_SOURCE_CHANGED', 'STALE_AGE')) = (stale_since IS NOT NULL)),
  CONSTRAINT context_objects_title_expiry_ck CHECK (title IS NULL OR title_expires_at IS NOT NULL)
);
CREATE INDEX IF NOT EXISTS ix_cob_source
  ON public.context_objects (tenant_id, source_system, source_object_id);

-- ---------------------------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.context_snapshots (
  id text NOT NULL CONSTRAINT context_snapshots_id_ck CHECK (id ~ '^css_[0-7][0-9A-HJKMNP-TV-Z]{25}$'),
  tenant_id text NOT NULL CONSTRAINT context_snapshots_tenant_fk REFERENCES public.tenants (id),
  purpose text NOT NULL
    CONSTRAINT context_snapshots_purpose_ck CHECK (purpose IN ('CHECKPOINT', 'PREVIEW', 'ON_DEMAND',
      'BACKGROUND_REFRESH', 'SANDBOX', 'DISCOVERY')),
  checkpoint text
    CONSTRAINT context_snapshots_checkpoint_kind_ck CHECK (checkpoint IN ('RUN_START',
      'CONTROLLED_APPROVAL', 'QUALIFICATION_DECISION', 'EXTERNAL_APPLICATION')),
  -- S10 run reference; no cross-module FK.
  run_id text CONSTRAINT context_snapshots_run_ck CHECK (run_id ~ '^run_[0-7][0-9A-HJKMNP-TV-Z]{25}$'),
  contract_id text,
  contract_hash text CONSTRAINT context_snapshots_contract_hash_ck CHECK (contract_hash ~ '^sha256:[0-9a-f]{64}$'),
  scope_kind text
    CONSTRAINT context_snapshots_scope_kind_ck CHECK (scope_kind IN ('QUALIFICATION_SCOPE', 'GENERIC')),
  scope_ref jsonb CONSTRAINT context_snapshots_scope_ref_ck CHECK (
    jsonb_typeof(scope_ref) = 'object' AND octet_length(scope_ref::text) <= 16384),
  scope_hash text CONSTRAINT context_snapshots_scope_hash_ck CHECK (scope_hash ~ '^sha256:[0-9a-f]{64}$'),
  scope_resolution jsonb CONSTRAINT context_snapshots_scope_resolution_ck CHECK (
    jsonb_typeof(scope_resolution) = 'object' AND octet_length(scope_resolution::text) <= 65536),
  access_context text NOT NULL
    CONSTRAINT context_snapshots_access_ck CHECK (
      access_context IN ('INVOKING_USER', 'APP_SERVICE_PRINCIPAL', 'SANDBOX_USER')),
  principal_kind text NOT NULL
    CONSTRAINT context_snapshots_principal_kind_ck CHECK (
      principal_kind IN ('USER', 'AGENT_ON_BEHALF_OF_USER', 'APP', 'SYSTEM_JOB')),
  -- accountId, or app (personal data when an accountId).
  principal_ref text NOT NULL
    CONSTRAINT context_snapshots_principal_ref_ck CHECK (char_length(principal_ref) BETWEEN 1 AND 160),
  evaluation_time timestamptz NOT NULL,
  checked_at timestamptz NOT NULL,
  fresh_until timestamptz,
  state text NOT NULL
    CONSTRAINT context_snapshots_state_ck CHECK (state IN ('known', 'unknown', 'stale', 'conflict')),
  state_reasons text[] NOT NULL DEFAULT '{}'
    CONSTRAINT context_snapshots_reasons_ck CHECK (cardinality(state_reasons) <= 64),
  policy jsonb NOT NULL CONSTRAINT context_snapshots_policy_ck CHECK (
    jsonb_typeof(policy) = 'object' AND policy ?& ARRAY['onIncomplete', 'onConflict', 'onStale']),
  applied_defaults jsonb NOT NULL DEFAULT '[]'
    CONSTRAINT context_snapshots_defaults_ck CHECK (jsonb_typeof(applied_defaults) = 'array'),
  versions jsonb NOT NULL CONSTRAINT context_snapshots_versions_ck CHECK (
    jsonb_typeof(versions) = 'object' AND versions ? 'deriverEngine'),
  discovery_summary jsonb NOT NULL
    CONSTRAINT context_snapshots_discovery_ck CHECK (jsonb_typeof(discovery_summary) = 'object'),
  -- READ_AT_CHECKPOINT; no atomic lock over external state is ever claimed (S05-DR-113).
  consistency jsonb NOT NULL CONSTRAINT context_snapshots_consistency_ck CHECK (
    consistency ->> 'model' = 'READ_AT_CHECKPOINT' AND consistency -> 'atomicExternalLock' = 'false'),
  previous_snapshot_id text,
  changed_fields text[] NOT NULL DEFAULT '{}'
    CONSTRAINT context_snapshots_changed_ck CHECK (cardinality(changed_fields) <= 256),
  reused_from_snapshot_id text,
  discovery_snapshot_ids text[] NOT NULL DEFAULT '{}'
    CONSTRAINT context_snapshots_discovery_ids_ck CHECK (cardinality(discovery_snapshot_ids) <= 20),
  live boolean NOT NULL,
  sandbox boolean NOT NULL DEFAULT false,
  data_origin text NOT NULL DEFAULT 'LIVE'
    CONSTRAINT context_snapshots_data_origin_ck CHECK (
      data_origin IN ('LIVE', 'SYNTHETIC', 'SANDBOX', 'RETROSPECTIVE')),
  namespace text CONSTRAINT context_snapshots_namespace_ck CHECK (namespace ~ '^demo:[a-z0-9-]{1,40}$'),
  snapshot_hash text NOT NULL
    CONSTRAINT context_snapshots_hash_ck CHECK (snapshot_hash ~ '^sha256:[0-9a-f]{64}$'),
  correlation_id text NOT NULL
    CONSTRAINT context_snapshots_correlation_ck CHECK (char_length(correlation_id) BETWEEN 1 AND 128),
  created_at timestamptz NOT NULL,
  CONSTRAINT context_snapshots_pkey PRIMARY KEY (id),
  CONSTRAINT context_snapshots_tenant_key UNIQUE (tenant_id, id),
  CONSTRAINT context_snapshots_contract_fk FOREIGN KEY (tenant_id, contract_id)
    REFERENCES public.context_contracts (tenant_id, id),
  CONSTRAINT context_snapshots_previous_fk FOREIGN KEY (tenant_id, previous_snapshot_id)
    REFERENCES public.context_snapshots (tenant_id, id),
  CONSTRAINT context_snapshots_reused_fk FOREIGN KEY (tenant_id, reused_from_snapshot_id)
    REFERENCES public.context_snapshots (tenant_id, id),
  -- A checkpoint is named exactly for CHECKPOINT snapshots.
  CONSTRAINT context_snapshots_checkpoint_ck CHECK ((purpose = 'CHECKPOINT') = (checkpoint IS NOT NULL)),
  -- Only DISCOVERY batches have no contract and no scope.
  CONSTRAINT context_snapshots_contract_ck CHECK (
    (purpose = 'DISCOVERY') = (contract_id IS NULL) AND (contract_id IS NULL) = (contract_hash IS NULL)),
  CONSTRAINT context_snapshots_scope_ck CHECK (purpose = 'DISCOVERY' OR (scope_kind IS NOT NULL
    AND scope_ref IS NOT NULL AND scope_hash IS NOT NULL AND scope_resolution IS NOT NULL)),
  -- SANDBOX_USER exactly for sandbox snapshots, which are SANDBOX data (S05-DR-124).
  CONSTRAINT context_snapshots_sandbox_ck CHECK (
    sandbox = (access_context = 'SANDBOX_USER') AND (NOT sandbox OR data_origin = 'SANDBOX')
    AND (purpose <> 'SANDBOX' OR sandbox)),
  -- The app principal only for background refresh, which never runs as a user (D-11, S05-DR-121).
  CONSTRAINT context_snapshots_background_ck CHECK (
    (purpose = 'BACKGROUND_REFRESH') = (access_context = 'APP_SERVICE_PRINCIPAL')
    AND (access_context = 'APP_SERVICE_PRINCIPAL') = (principal_kind IN ('APP', 'SYSTEM_JOB'))),
  -- Discovery batches hold candidates only: never known, never fresh, never reused (S05-DR-133).
  CONSTRAINT context_snapshots_discovery_shape_ck CHECK (purpose <> 'DISCOVERY' OR (
    state = 'unknown' AND fresh_until IS NULL AND reused_from_snapshot_id IS NULL)),
  CONSTRAINT context_snapshots_reuse_ck CHECK (
    reused_from_snapshot_id IS NULL OR purpose IN ('CHECKPOINT', 'ON_DEMAND', 'SANDBOX')),
  CONSTRAINT context_snapshots_self_ck CHECK (
    previous_snapshot_id IS DISTINCT FROM id AND reused_from_snapshot_id IS DISTINCT FROM id),
  CONSTRAINT context_snapshots_previous_run_ck CHECK (previous_snapshot_id IS NULL OR run_id IS NOT NULL)
);
CREATE INDEX IF NOT EXISTS ix_css_run
  ON public.context_snapshots (tenant_id, run_id, created_at DESC) WHERE run_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS ix_css_reuse
  ON public.context_snapshots (tenant_id, contract_id, scope_hash, checkpoint, principal_ref,
    access_context, fresh_until DESC) WHERE purpose = 'CHECKPOINT';
CREATE INDEX IF NOT EXISTS ix_css_discovery
  ON public.context_snapshots (tenant_id, principal_ref, created_at DESC) WHERE purpose = 'DISCOVERY';

-- ---------------------------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.context_snapshot_sources (
  tenant_id text NOT NULL CONSTRAINT context_snapshot_sources_tenant_fk REFERENCES public.tenants (id),
  snapshot_id text NOT NULL,
  -- qualityFindingRegister, policyPages or discovery:<queryKey>.
  source_key text NOT NULL CONSTRAINT context_snapshot_sources_key_ck CHECK (
    source_key ~ '^([a-z][a-zA-Z0-9]{0,63}|discovery:[a-z0-9][a-z0-9.-]{0,80})$'),
  role text NOT NULL
    CONSTRAINT context_snapshot_sources_role_ck CHECK (role IN ('REQUIRED', 'OPTIONAL', 'DISCOVERY')),
  adapter_ref text NOT NULL CONSTRAINT context_snapshot_sources_adapter_ck CHECK (
    adapter_ref ~ '^adapter:[a-z0-9][a-z0-9.-]{0,80}@[0-9]+\.[0-9]+\.[0-9]+$'),
  adapter_kind text NOT NULL
    CONSTRAINT context_snapshot_sources_kind_ck CHECK (adapter_kind IN ('DISCOVERY', 'AUTHORITATIVE')),
  coverage text NOT NULL
    CONSTRAINT context_snapshot_sources_coverage_ck CHECK (coverage IN ('COMPLETE_WITHIN_DECLARED_SCOPE',
      'PARTIAL', 'UNAVAILABLE', 'ACCESS_LIMITED', 'UNSUPPORTED', 'UNKNOWN')),
  reasons text[] NOT NULL DEFAULT '{}'
    CONSTRAINT context_snapshot_sources_reasons_ck CHECK (cardinality(reasons) <= 64),
  -- {templateRef, projectIds[], boundValuesHash, fieldMappingVersion}; never the bound values.
  declared_scope jsonb NOT NULL CONSTRAINT context_snapshot_sources_scope_ck CHECK (
    jsonb_typeof(declared_scope) = 'object' AND NOT declared_scope ? 'boundValues'
    AND octet_length(declared_scope::text) <= 8192),
  access_context text NOT NULL
    CONSTRAINT context_snapshot_sources_access_ck CHECK (
      access_context IN ('INVOKING_USER', 'APP_SERVICE_PRINCIPAL', 'SANDBOX_USER')),
  principal_ref text NOT NULL
    CONSTRAINT context_snapshot_sources_principal_ck CHECK (char_length(principal_ref) BETWEEN 1 AND 160),
  call_path text CONSTRAINT context_snapshot_sources_call_path_ck CHECK (call_path IN (
    'GATEWAY_USER', 'GATEWAY_APP', 'BACKEND_AS_USER', 'FRONTEND_BRIDGE', 'FIXTURE')),
  upstream_query_id text
    CONSTRAINT context_snapshot_sources_upstream_ck CHECK (char_length(upstream_query_id) <= 256),
  checked_at timestamptz NOT NULL,
  max_age_seconds integer
    CONSTRAINT context_snapshot_sources_max_age_ck CHECK (max_age_seconds BETWEEN 1 AND 86400),
  fresh_until timestamptz,
  duration_ms integer NOT NULL
    CONSTRAINT context_snapshot_sources_duration_ck CHECK (duration_ms BETWEEN 0 AND 3600000),
  pages_fetched integer NOT NULL DEFAULT 0
    CONSTRAINT context_snapshot_sources_pages_ck CHECK (pages_fetched >= 0),
  records_returned integer NOT NULL DEFAULT 0
    CONSTRAINT context_snapshot_sources_records_ck CHECK (records_returned >= 0),
  candidate_count integer
    CONSTRAINT context_snapshot_sources_candidates_ck CHECK (candidate_count >= 0),
  truncated boolean NOT NULL DEFAULT false,
  truncation_reason text CONSTRAINT context_snapshot_sources_truncation_ck CHECK (
    truncation_reason IN ('MAX_RECORDS', 'MAX_PAGES', 'DEADLINE', 'CANDIDATE_LIMIT', 'UPSTREAM_CAP')),
  unsupported_fields text[] NOT NULL DEFAULT '{}',
  missing_scopes text[] NOT NULL DEFAULT '{}',
  query_fingerprint text
    CONSTRAINT context_snapshot_sources_fingerprint_ck CHECK (query_fingerprint ~ '^sha256:[0-9a-f]{64}$'),
  outcome text NOT NULL
    CONSTRAINT context_snapshot_sources_outcome_ck CHECK (outcome IN ('OK', 'PARTIAL', 'DENIED',
      'UNAVAILABLE', 'TIMEOUT', 'NOT_QUERIED', 'ERROR', 'UNSUPPORTED_SOURCE')),
  -- Keys, versions, mapped domain values (CONFIDENTIAL) and applicability; never titles.
  observed_objects jsonb NOT NULL DEFAULT '[]'
    CONSTRAINT context_snapshot_sources_observed_ck CHECK (jsonb_typeof(observed_objects) = 'array'),
  observed_object_keys text[] NOT NULL DEFAULT '{}',
  default_applied boolean NOT NULL DEFAULT false,
  live boolean NOT NULL,
  CONSTRAINT context_snapshot_sources_pkey PRIMARY KEY (snapshot_id, source_key),
  CONSTRAINT context_snapshot_sources_snapshot_fk FOREIGN KEY (tenant_id, snapshot_id)
    REFERENCES public.context_snapshots (tenant_id, id),
  CONSTRAINT context_snapshot_sources_truncated_ck CHECK (truncated = (truncation_reason IS NOT NULL)),
  -- DISCOVERY is never complete (S05-DR-096); completeness needs an untruncated OK result.
  CONSTRAINT context_snapshot_sources_complete_ck CHECK (coverage <> 'COMPLETE_WITHIN_DECLARED_SCOPE'
    OR (adapter_kind = 'AUTHORITATIVE' AND outcome = 'OK' AND NOT truncated)),
  CONSTRAINT context_snapshot_sources_discovery_ck CHECK (
    (role = 'DISCOVERY') = (source_key LIKE 'discovery:%')
    AND (role <> 'DISCOVERY' OR adapter_kind = 'DISCOVERY')
    AND (candidate_count IS NULL OR role = 'DISCOVERY')),
  CONSTRAINT context_snapshot_sources_fresh_ck CHECK (
    (max_age_seconds IS NULL) = (fresh_until IS NULL)
    AND (fresh_until IS NULL OR fresh_until = checked_at + make_interval(secs => max_age_seconds)))
);
CREATE INDEX IF NOT EXISTS ix_csss_observed
  ON public.context_snapshot_sources USING gin (observed_object_keys);

-- ---------------------------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.context_facts (
  id text NOT NULL CONSTRAINT context_facts_id_ck CHECK (id ~ '^cfa_[0-7][0-9A-HJKMNP-TV-Z]{25}$'),
  tenant_id text NOT NULL CONSTRAINT context_facts_tenant_fk REFERENCES public.tenants (id),
  snapshot_id text NOT NULL,
  fact_name text NOT NULL CONSTRAINT context_facts_fact_ck CHECK (fact_name ~ '^[a-z][a-zA-Z0-9]{0,63}$'),
  schema_ref text NOT NULL CONSTRAINT context_facts_schema_ck CHECK (
    schema_ref ~ '^schema:[a-z0-9][a-z0-9.-]{0,80}@[0-9]+\.[0-9]+\.[0-9]+$'),
  field_name text NOT NULL CONSTRAINT context_facts_field_ck CHECK (field_name ~ '^[a-z][a-zA-Z0-9]{0,63}$'),
  required boolean NOT NULL,
  -- SQL NULL = not known (CDR-005); never a JSON null.
  value jsonb CONSTRAINT context_facts_value_ck CHECK (
    value <> 'null'::jsonb AND octet_length(value::text) <= 65536),
  value_state text NOT NULL
    CONSTRAINT context_facts_value_state_ck CHECK (value_state IN ('VALUE', 'NULL_UNKNOWN',
      'NULL_CONFLICT', 'NULL_STALE', 'DEFAULT_APPLIED', 'SYSTEM')),
  reasons text[] NOT NULL DEFAULT '{}'
    CONSTRAINT context_facts_reasons_ck CHECK (cardinality(reasons) <= 64),
  provenance_class text NOT NULL
    CONSTRAINT context_facts_provenance_ck CHECK (provenance_class IN ('AUTHORITATIVE_SOURCE',
      'USER_PROVIDED', 'DERIVED', 'AI_SUGGESTION', 'UNVERIFIED_EXTERNAL')),
  query_methods text[] NOT NULL DEFAULT '{}'
    CONSTRAINT context_facts_query_methods_ck CHECK (context.all_in(query_methods,
      ARRAY['TEAMWORK_GRAPH', 'DIRECT_SOURCE_API', 'HUMAN_PROVIDED', 'OFFLINE_FIXTURE'])),
  discovery_methods text[] NOT NULL DEFAULT '{}'
    CONSTRAINT context_facts_discovery_methods_ck CHECK (context.all_in(discovery_methods,
      ARRAY['TEAMWORK_GRAPH', 'DIRECT_SOURCE_API', 'HUMAN_PROVIDED', 'OFFLINE_FIXTURE'])),
  verification_status text NOT NULL
    CONSTRAINT context_facts_verification_ck CHECK (verification_status IN (
      'VERIFIED_BY_AUTHORITATIVE_SOURCE', 'DISCOVERED_UNVERIFIED', 'HUMAN_ASSERTED', 'NOT_VERIFIABLE')),
  graph_attributed boolean NOT NULL DEFAULT false,
  source_refs jsonb NOT NULL DEFAULT '[]'
    CONSTRAINT context_facts_source_refs_ck CHECK (jsonb_typeof(source_refs) = 'array'),
  inclusion jsonb NOT NULL DEFAULT '[]'
    CONSTRAINT context_facts_inclusion_ck CHECK (jsonb_typeof(inclusion) = 'array'),
  created_at timestamptz NOT NULL,
  CONSTRAINT context_facts_pkey PRIMARY KEY (id),
  CONSTRAINT context_facts_field_key UNIQUE (snapshot_id, fact_name, field_name),
  CONSTRAINT context_facts_snapshot_fk FOREIGN KEY (tenant_id, snapshot_id)
    REFERENCES public.context_snapshots (tenant_id, id),
  -- A value is held exactly when the state says one is.
  CONSTRAINT context_facts_null_ck CHECK (
    (value IS NULL) = (value_state IN ('NULL_UNKNOWN', 'NULL_CONFLICT', 'NULL_STALE'))),
  -- Graph attribution needs a Graph discovery behind the value (S05-DR-013).
  CONSTRAINT context_facts_graph_ck CHECK (NOT graph_attributed OR 'TEAMWORK_GRAPH' = ANY (discovery_methods))
);

-- ---------------------------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.context_edges (
  id text NOT NULL CONSTRAINT context_edges_id_ck CHECK (id ~ '^ced_[0-7][0-9A-HJKMNP-TV-Z]{25}$'),
  tenant_id text NOT NULL CONSTRAINT context_edges_tenant_fk REFERENCES public.tenants (id),
  from_object_id text NOT NULL,
  to_object_id text NOT NULL,
  relationship text NOT NULL
    CONSTRAINT context_edges_relationship_ck CHECK (relationship IN ('GOVERNS', 'DERIVED_FROM',
      'OWNED_BY', 'ASSIGNED_TO', 'RELATED_TO', 'IMPLEMENTS', 'EVIDENCES', 'BLOCKED_BY', 'SUPERSEDES',
      'AFFECTS', 'APPROVED_BY', 'EXECUTED_UNDER')),
  native_type text CONSTRAINT context_edges_native_type_ck CHECK (char_length(native_type) <= 255),
  native_source text NOT NULL
    CONSTRAINT context_edges_native_source_ck CHECK (native_source IN ('TEAMWORK_GRAPH',
      'JIRA_ISSUE_LINK', 'JIRA_FIELD', 'CONFLUENCE_LINK', 'PROCEDUREOS', 'SUBJECT_MAPPING')),
  relmap_version text NOT NULL
    CONSTRAINT context_edges_relmap_ck CHECK (relmap_version ~ '^relmap@[0-9]+\.[0-9]+\.[0-9]+$'),
  verification_status text NOT NULL
    CONSTRAINT context_edges_verification_ck CHECK (verification_status IN (
      'VERIFIED_BY_AUTHORITATIVE_SOURCE', 'DISCOVERED_UNVERIFIED', 'HUMAN_ASSERTED', 'NOT_VERIFIABLE')),
  discovered_via text NOT NULL
    CONSTRAINT context_edges_discovered_via_ck CHECK (discovered_via IN (
      'TEAMWORK_GRAPH', 'DIRECT_SOURCE_API', 'HUMAN_PROVIDED', 'OFFLINE_FIXTURE')),
  discovery_snapshot_id text,
  first_seen_at timestamptz NOT NULL,
  last_seen_at timestamptz NOT NULL,
  data_origin text NOT NULL DEFAULT 'LIVE'
    CONSTRAINT context_edges_data_origin_ck CHECK (
      data_origin IN ('LIVE', 'SYNTHETIC', 'SANDBOX', 'RETROSPECTIVE')),
  CONSTRAINT context_edges_pkey PRIMARY KEY (id),
  CONSTRAINT context_edges_from_fk FOREIGN KEY (tenant_id, from_object_id)
    REFERENCES public.context_objects (tenant_id, id),
  CONSTRAINT context_edges_to_fk FOREIGN KEY (tenant_id, to_object_id)
    REFERENCES public.context_objects (tenant_id, id),
  CONSTRAINT context_edges_discovery_fk FOREIGN KEY (tenant_id, discovery_snapshot_id)
    REFERENCES public.context_snapshots (tenant_id, id),
  CONSTRAINT context_edges_seen_ck CHECK (last_seen_at >= first_seen_at)
);
CREATE UNIQUE INDEX IF NOT EXISTS ux_ced_edge
  ON public.context_edges (tenant_id, from_object_id, to_object_id, relationship, native_source,
    coalesce(native_type, ''));

-- ---------------------------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.context_refresh_jobs (
  id text NOT NULL CONSTRAINT context_refresh_jobs_id_ck CHECK (id ~ '^crj_[0-7][0-9A-HJKMNP-TV-Z]{25}$'),
  tenant_id text NOT NULL CONSTRAINT context_refresh_jobs_tenant_fk REFERENCES public.tenants (id),
  -- ctx-refresh:{tenantId}:{runId}:{contractId} (dedupe, S05-DR-150).
  job_key text NOT NULL CONSTRAINT context_refresh_jobs_key_ck CHECK (
    job_key = 'ctx-refresh:' || tenant_id || ':' || run_id || ':' || contract_id),
  run_id text NOT NULL CONSTRAINT context_refresh_jobs_run_ck CHECK (run_id ~ '^run_[0-7][0-9A-HJKMNP-TV-Z]{25}$'),
  contract_id text NOT NULL,
  scope_ref jsonb NOT NULL CONSTRAINT context_refresh_jobs_scope_ref_ck CHECK (
    jsonb_typeof(scope_ref) = 'object' AND octet_length(scope_ref::text) <= 16384),
  scope_hash text NOT NULL
    CONSTRAINT context_refresh_jobs_scope_hash_ck CHECK (scope_hash ~ '^sha256:[0-9a-f]{64}$'),
  trigger text NOT NULL
    CONSTRAINT context_refresh_jobs_trigger_ck CHECK (trigger IN ('SOURCE_VERSION_CHANGED',
      'FRESHNESS_EXPIRING', 'SCHEDULED', 'INTEGRATION_EVENT', 'MANUAL')),
  status text NOT NULL DEFAULT 'QUEUED'
    CONSTRAINT context_refresh_jobs_status_ck CHECK (status IN ('QUEUED', 'RUNNING', 'SUCCEEDED',
      'SKIPPED_NOT_APPROVED', 'FAILED_RETRYABLE', 'FAILED_PERMANENT', 'SUPERSEDED', 'CANCELLED')),
  principal_mode text NOT NULL
    CONSTRAINT context_refresh_jobs_principal_ck CHECK (principal_mode IN ('BACKGROUND_APP', 'NONE')),
  source_keys text[] NOT NULL DEFAULT '{}'
    CONSTRAINT context_refresh_jobs_sources_ck CHECK (cardinality(source_keys) <= 40),
  skipped_source_keys text[] NOT NULL DEFAULT '{}'
    CONSTRAINT context_refresh_jobs_skipped_ck CHECK (cardinality(skipped_source_keys) <= 40),
  source_event_id text CONSTRAINT context_refresh_jobs_event_ck CHECK (char_length(source_event_id) <= 64),
  attempts integer NOT NULL DEFAULT 0,
  max_attempts integer NOT NULL DEFAULT 5,
  next_attempt_at timestamptz,
  last_error_code text CONSTRAINT context_refresh_jobs_error_ck CHECK (char_length(last_error_code) <= 64),
  result_snapshot_id text,
  changed_fields text[] NOT NULL DEFAULT '{}'
    CONSTRAINT context_refresh_jobs_changed_ck CHECK (cardinality(changed_fields) <= 256),
  superseded_by_id text,
  -- system:<consumer>, or the accountId of a MANUAL request (personal data).
  requested_by text NOT NULL
    CONSTRAINT context_refresh_jobs_requested_by_ck CHECK (char_length(requested_by) BETWEEN 1 AND 160),
  data_origin text NOT NULL DEFAULT 'LIVE'
    CONSTRAINT context_refresh_jobs_data_origin_ck CHECK (
      data_origin IN ('LIVE', 'SYNTHETIC', 'SANDBOX', 'RETROSPECTIVE')),
  namespace text CONSTRAINT context_refresh_jobs_namespace_ck CHECK (namespace ~ '^demo:[a-z0-9-]{1,40}$'),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  finished_at timestamptz,
  CONSTRAINT context_refresh_jobs_pkey PRIMARY KEY (id),
  CONSTRAINT context_refresh_jobs_tenant_key UNIQUE (tenant_id, id),
  CONSTRAINT context_refresh_jobs_contract_fk FOREIGN KEY (tenant_id, contract_id)
    REFERENCES public.context_contracts (tenant_id, id),
  CONSTRAINT context_refresh_jobs_result_fk FOREIGN KEY (tenant_id, result_snapshot_id)
    REFERENCES public.context_snapshots (tenant_id, id),
  CONSTRAINT context_refresh_jobs_superseded_fk FOREIGN KEY (tenant_id, superseded_by_id)
    REFERENCES public.context_refresh_jobs (tenant_id, id),
  CONSTRAINT context_refresh_jobs_attempts_ck CHECK (
    max_attempts BETWEEN 1 AND 5 AND attempts BETWEEN 0 AND max_attempts),
  -- Finished exactly in a terminal status; a success names its snapshot.
  CONSTRAINT context_refresh_jobs_finished_ck CHECK (
    (status IN ('QUEUED', 'RUNNING', 'FAILED_RETRYABLE')) = (finished_at IS NULL)
    AND (status <> 'SUCCEEDED' OR result_snapshot_id IS NOT NULL)
    AND (status <> 'SUPERSEDED' OR superseded_by_id IS NOT NULL)),
  CONSTRAINT context_refresh_jobs_retry_ck CHECK (status <> 'FAILED_RETRYABLE' OR next_attempt_at IS NOT NULL),
  CONSTRAINT context_refresh_jobs_principal_sources_ck CHECK (
    principal_mode = 'BACKGROUND_APP' OR cardinality(source_keys) = 0)
);
CREATE UNIQUE INDEX IF NOT EXISTS ux_crj_active
  ON public.context_refresh_jobs (tenant_id, job_key)
  WHERE status IN ('QUEUED', 'RUNNING', 'FAILED_RETRYABLE');
CREATE INDEX IF NOT EXISTS ix_crj_run
  ON public.context_refresh_jobs (tenant_id, run_id, created_at DESC);

-- ---------------------------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.graph_query_registry (
  tenant_id text NOT NULL CONSTRAINT graph_query_registry_tenant_fk REFERENCES public.tenants (id),
  query_key text NOT NULL
    CONSTRAINT graph_query_registry_key_ck CHECK (query_key ~ '^[a-z0-9][a-z0-9.-]{0,80}$'),
  query_version text NOT NULL
    CONSTRAINT graph_query_registry_version_ck CHECK (query_version ~ '^[0-9]+\.[0-9]+\.[0-9]+$'),
  query_ref text NOT NULL,
  -- [VERIFY: SPK-02] the kinds the Teamwork Graph API offers.
  query_kind text NOT NULL
    CONSTRAINT graph_query_registry_kind_ck CHECK (query_kind IN ('CURATED', 'PERSISTED')),
  -- Recorded from SPK-02 evidence; never guessed.
  upstream_query_id text NOT NULL
    CONSTRAINT graph_query_registry_upstream_ck CHECK (char_length(upstream_query_id) BETWEEN 1 AND 256),
  description_key text NOT NULL
    CONSTRAINT graph_query_registry_description_ck CHECK (description_key ~ '^[a-z][a-zA-Z0-9.]{0,127}$'),
  object_scopes text[] NOT NULL,
  manifest_scopes text[] NOT NULL,
  variables_schema jsonb NOT NULL
    CONSTRAINT graph_query_registry_variables_ck CHECK (jsonb_typeof(variables_schema) = 'object'),
  output_mapping jsonb NOT NULL
    CONSTRAINT graph_query_registry_output_ck CHECK (jsonb_typeof(output_mapping) = 'object'),
  max_results integer NOT NULL
    CONSTRAINT graph_query_registry_max_results_ck CHECK (max_results BETWEEN 1 AND 200),
  call_paths text[] NOT NULL CONSTRAINT graph_query_registry_call_paths_ck CHECK (
    cardinality(call_paths) >= 1 AND context.all_in(call_paths, ARRAY['BACKEND_AS_USER', 'FRONTEND_BRIDGE'])),
  status text NOT NULL DEFAULT 'DECLARED'
    CONSTRAINT graph_query_registry_status_ck CHECK (
      status IN ('DECLARED', 'VERIFIED', 'DEGRADED', 'DISABLED')),
  consecutive_failures integer NOT NULL DEFAULT 0
    CONSTRAINT graph_query_registry_failures_ck CHECK (consecutive_failures >= 0),
  last_verified_at timestamptz,
  -- accountId of the verifying admin (personal data).
  last_verified_by text
    CONSTRAINT graph_query_registry_verified_by_ck CHECK (char_length(last_verified_by) <= 160),
  last_failure_code text
    CONSTRAINT graph_query_registry_failure_code_ck CHECK (char_length(last_failure_code) <= 64),
  last_failure_at timestamptz,
  data_origin text NOT NULL DEFAULT 'LIVE'
    CONSTRAINT graph_query_registry_data_origin_ck CHECK (
      data_origin IN ('LIVE', 'SYNTHETIC', 'SANDBOX', 'RETROSPECTIVE')),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT graph_query_registry_pkey PRIMARY KEY (tenant_id, query_key, query_version),
  CONSTRAINT graph_query_registry_ref_ck CHECK (
    query_ref = 'graph-query:' || query_key || '@' || query_version),
  CONSTRAINT graph_query_registry_verified_pair_ck CHECK (
    (last_verified_at IS NULL) = (last_verified_by IS NULL)),
  -- Only a verified query runs; verifying needs a record of who verified it (S05-DR-087).
  CONSTRAINT graph_query_registry_verified_ck CHECK (
    status NOT IN ('VERIFIED', 'DEGRADED') OR last_verified_at IS NOT NULL)
);

-- ---------------------------------------------------------------------------------------------
SELECT kernel.apply_tenant_rls('public.context_objects');
SELECT kernel.apply_tenant_rls('public.context_snapshots');
SELECT kernel.apply_tenant_rls('public.context_snapshot_sources');
SELECT kernel.apply_tenant_rls('public.context_facts');
SELECT kernel.apply_tenant_rls('public.context_edges');
SELECT kernel.apply_tenant_rls('public.context_refresh_jobs');
SELECT kernel.apply_tenant_rls('public.graph_query_registry');

REVOKE ALL ON public.context_objects, public.context_snapshots, public.context_snapshot_sources,
  public.context_facts, public.context_edges, public.context_refresh_jobs,
  public.graph_query_registry FROM pos_app;

-- Snapshots, their sources and facts: insert-only (S05-DR-130).
GRANT SELECT, INSERT ON public.context_snapshots, public.context_snapshot_sources,
  public.context_facts TO pos_app;
SELECT kernel.apply_insert_only('public.context_snapshots');
SELECT kernel.apply_insert_only('public.context_snapshot_sources');
SELECT kernel.apply_insert_only('public.context_facts');

-- Mutable tables: named columns only (S05-DR-174).
GRANT SELECT, INSERT ON public.context_objects, public.context_edges, public.context_refresh_jobs,
  public.graph_query_registry TO pos_app;
GRANT UPDATE (display_key, canonical_url, title, title_expires_at, source_version,
  verification_status, last_access_context, last_retrieved_at, freshness_state, stale_reason,
  stale_since, last_stale_event_id, updated_at) ON public.context_objects TO pos_app;
GRANT UPDATE (verification_status, last_seen_at, discovery_snapshot_id)
  ON public.context_edges TO pos_app;
GRANT UPDATE (status, source_keys, skipped_source_keys, attempts, next_attempt_at, last_error_code,
  result_snapshot_id, changed_fields, superseded_by_id, updated_at, finished_at)
  ON public.context_refresh_jobs TO pos_app;
GRANT UPDATE (status, consecutive_failures, last_verified_at, last_verified_by, last_failure_code,
  last_failure_at, updated_at) ON public.graph_query_registry TO pos_app;
SELECT kernel.set_mutability('public.context_objects', 'M');
SELECT kernel.set_mutability('public.context_edges', 'M');
SELECT kernel.set_mutability('public.context_refresh_jobs', 'M');
SELECT kernel.set_mutability('public.graph_query_registry', 'M');
