-- 0017_source_core
-- Sources, immutable snapshots and clauses, and sync state (S04 design §3.1–3.3, §3.5; S04-DR-004,
-- S04-DR-005, S04-DR-011, S04-DR-013, S04-DR-133, INV-01). References are composite per tenant
-- and per source, so a row cannot point at another tenant's or another source's snapshot or
-- clause. sources.current_snapshot_id is deferred, so a first import may insert the source and its
-- snapshot in one transaction in either order. Snapshots and clauses are insert-only for pos_app
-- (class I); content purge is an R2 S22 role. Blob keys are tenant-prefixed and content-addressed,
-- built from the row's own tenant, source and hash. Titles, URLs, heading paths and clause text
-- are CONFIDENTIAL and never leave through logs, events or audit. Idempotent DDL only.

SET LOCAL lock_timeout = '5s';
SET LOCAL statement_timeout = '5min';

-- ---------------------------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.sources (
  id text NOT NULL CONSTRAINT sources_id_ck CHECK (id ~ '^src_[0-7][0-9A-HJKMNP-TV-Z]{25}$'),
  tenant_id text NOT NULL CONSTRAINT sources_tenant_fk REFERENCES public.tenants (id),
  source_type text NOT NULL CONSTRAINT sources_type_ck CHECK (
    source_type IN ('CONFLUENCE_PAGE', 'UPLOAD_PDF', 'UPLOAD_DOCX', 'CONNECTOR')),
  -- Confluence page ID, upload source key or connector external ID.
  external_id text NOT NULL CONSTRAINT sources_external_id_ck CHECK (
    char_length(external_id) BETWEEN 1 AND 256
    AND (source_type <> 'CONFLUENCE_PAGE' OR external_id ~ '^[0-9]{1,20}$')),
  -- R3 connectors only.
  connector_key text CONSTRAINT sources_connector_key_ck CHECK (
    (source_type = 'CONNECTOR') = (connector_key IS NOT NULL)
    AND (connector_key IS NULL OR connector_key ~ '^[a-z][a-z0-9._:-]{0,127}$')),
  confluence_space_id text CONSTRAINT sources_space_id_ck CHECK (confluence_space_id ~ '^[0-9]{1,20}$'),
  confluence_space_key text CONSTRAINT sources_space_key_ck CHECK (char_length(confluence_space_key) BETWEEN 1 AND 255),
  -- Canonical web URL without tokens (CONFIDENTIAL).
  url text CONSTRAINT sources_url_ck CHECK (url ~ '^https://' AND char_length(url) <= 2048),
  -- Latest imported title (CONFIDENTIAL).
  title text CONSTRAINT sources_title_ck CHECK (char_length(title) <= 1000),
  status text NOT NULL DEFAULT 'ACTIVE' CONSTRAINT sources_status_ck CHECK (status IN ('ACTIVE', 'ARCHIVED')),
  current_snapshot_id text
    CONSTRAINT sources_current_snapshot_ck CHECK (current_snapshot_id ~ '^snp_[0-7][0-9A-HJKMNP-TV-Z]{25}$'),
  latest_imported_version integer CONSTRAINT sources_latest_imported_ck CHECK (latest_imported_version >= 1),
  -- RE2-validated by the import command (S04-DR-030).
  clause_id_pattern text CONSTRAINT sources_pattern_ck CHECK (char_length(clause_id_pattern) BETWEEN 1 AND 200),
  -- R3 duplicate detection (S04-DR-121).
  duplicate_status text CONSTRAINT sources_duplicate_status_ck CHECK (
    duplicate_status IN ('CANONICAL', 'DUPLICATE', 'NEAR_DUPLICATE')),
  duplicate_of_source_id text
    CONSTRAINT sources_duplicate_of_ck CHECK (duplicate_of_source_id ~ '^src_[0-7][0-9A-HJKMNP-TV-Z]{25}$'),
  data_origin text NOT NULL CONSTRAINT sources_data_origin_ck
    CHECK (data_origin IN ('LIVE', 'SYNTHETIC', 'SANDBOX', 'RETROSPECTIVE')),
  namespace text CONSTRAINT sources_namespace_ck CHECK (namespace ~ '^demo:[a-z0-9-]{1,40}$'),
  created_by_account_id text NOT NULL
    CONSTRAINT sources_created_by_ck CHECK (created_by_account_id ~ '^[A-Za-z0-9][A-Za-z0-9:_-]{0,127}$'),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  revision bigint NOT NULL DEFAULT 1 CONSTRAINT sources_revision_ck CHECK (revision >= 1),
  CONSTRAINT sources_pkey PRIMARY KEY (id),
  CONSTRAINT sources_external_key UNIQUE (tenant_id, source_type, external_id),
  CONSTRAINT sources_tenant_key UNIQUE (tenant_id, id),
  CONSTRAINT sources_duplicate_of_fk FOREIGN KEY (tenant_id, duplicate_of_source_id)
    REFERENCES public.sources (tenant_id, id),
  CONSTRAINT sources_duplicate_self_ck CHECK (duplicate_of_source_id <> id),
  CONSTRAINT sources_current_version_ck CHECK (
    (current_snapshot_id IS NULL) = (latest_imported_version IS NULL))
);

CREATE INDEX IF NOT EXISTS sources_status_idx ON public.sources (tenant_id, status);
CREATE INDEX IF NOT EXISTS sources_namespace_idx ON public.sources (tenant_id, namespace)
  WHERE namespace IS NOT NULL;

-- ---------------------------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.source_snapshots (
  id text NOT NULL CONSTRAINT source_snapshots_id_ck CHECK (id ~ '^snp_[0-7][0-9A-HJKMNP-TV-Z]{25}$'),
  tenant_id text NOT NULL CONSTRAINT source_snapshots_tenant_fk REFERENCES public.tenants (id),
  source_id text NOT NULL,
  -- Confluence version number, or the upload sequence.
  source_version integer NOT NULL CONSTRAINT source_snapshots_version_ck CHECK (source_version >= 1),
  edited_at timestamptz,
  edited_by_account_id text
    CONSTRAINT source_snapshots_edited_by_ck CHECK (edited_by_account_id ~ '^[A-Za-z0-9][A-Za-z0-9:_-]{0,127}$'),
  page_created_at timestamptz,
  page_created_by_account_id text CONSTRAINT source_snapshots_page_created_by_ck
    CHECK (page_created_by_account_id ~ '^[A-Za-z0-9][A-Za-z0-9:_-]{0,127}$'),
  -- Title as of this version (CONFIDENTIAL).
  title text CONSTRAINT source_snapshots_title_ck CHECK (char_length(title) <= 1000),
  space_key text CONSTRAINT source_snapshots_space_key_ck CHECK (char_length(space_key) BETWEEN 1 AND 255),
  url text CONSTRAINT source_snapshots_url_ck CHECK (url ~ '^https://' AND char_length(url) <= 2048),
  retrieved_at timestamptz NOT NULL,
  retrieved_by_account_id text NOT NULL
    CONSTRAINT source_snapshots_retrieved_by_ck CHECK (retrieved_by_account_id ~ '^[A-Za-z0-9][A-Za-z0-9:_-]{0,127}$'),
  access_context text NOT NULL DEFAULT 'INVOKING_USER' CONSTRAINT source_snapshots_access_context_ck
    CHECK (access_context IN ('INVOKING_USER', 'APP_SERVICE_PRINCIPAL', 'SANDBOX_USER')),
  body_format text NOT NULL CONSTRAINT source_snapshots_body_format_ck
    CHECK (body_format IN ('ADF', 'STORAGE', 'PDF', 'DOCX', 'CONNECTOR')),
  storage_mode text NOT NULL CONSTRAINT source_snapshots_storage_mode_ck
    CHECK (storage_mode IN ('FULL_SNAPSHOT', 'REFERENCE_ONLY')),
  -- NULL in REFERENCE_ONLY mode or once purged (R2).
  raw_object_key text,
  -- sha256 of the raw body bytes.
  raw_hash text NOT NULL CONSTRAINT source_snapshots_raw_hash_ck CHECK (raw_hash ~ '^sha256:[0-9a-f]{64}$'),
  normalized_object_key text,
  -- sha256 over the RFC 8785 canonical JSON of the block model (S04-DR-014).
  content_hash text NOT NULL
    CONSTRAINT source_snapshots_content_hash_ck CHECK (content_hash ~ '^sha256:[0-9a-f]{64}$'),
  normalizer_version text NOT NULL
    CONSTRAINT source_snapshots_normalizer_ck CHECK (normalizer_version ~ '^norm@[0-9]{1,4}\.[0-9]{1,4}\.[0-9]{1,4}$'),
  segmenter_version text NOT NULL
    CONSTRAINT source_snapshots_segmenter_ck CHECK (segmenter_version ~ '^seg@[0-9]{1,4}\.[0-9]{1,4}\.[0-9]{1,4}$'),
  matcher_version text NOT NULL
    CONSTRAINT source_snapshots_matcher_ck CHECK (matcher_version ~ '^match@[0-9]{1,4}\.[0-9]{1,4}\.[0-9]{1,4}$'),
  -- The earlier snapshot this one's clauses were matched against.
  predecessor_snapshot_id text,
  renormalized_from_snapshot_id text,
  size_bytes integer NOT NULL CONSTRAINT source_snapshots_size_ck CHECK (size_bytes BETWEEN 0 AND 5242880),
  block_count integer NOT NULL CONSTRAINT source_snapshots_blocks_ck CHECK (block_count BETWEEN 0 AND 5000),
  clause_count integer NOT NULL CONSTRAINT source_snapshots_clauses_ck CHECK (clause_count BETWEEN 0 AND 2000),
  -- SnapshotWarning[]: codes, block IDs and macro names or clause IDs only.
  warnings jsonb NOT NULL DEFAULT '[]' CONSTRAINT source_snapshots_warnings_ck CHECK (
    jsonb_typeof(warnings) = 'array' AND jsonb_array_length(warnings) <= 500
    AND octet_length(warnings::text) <= 131072),
  -- R3 near-duplicate detection.
  minhash_signature bytea CONSTRAINT source_snapshots_minhash_ck CHECK (octet_length(minhash_signature) <= 4096),
  data_origin text NOT NULL CONSTRAINT source_snapshots_data_origin_ck
    CHECK (data_origin IN ('LIVE', 'SYNTHETIC', 'SANDBOX', 'RETROSPECTIVE')),
  namespace text CONSTRAINT source_snapshots_namespace_ck CHECK (namespace ~ '^demo:[a-z0-9-]{1,40}$'),
  created_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT source_snapshots_pkey PRIMARY KEY (id),
  CONSTRAINT source_snapshots_version_key UNIQUE (tenant_id, source_id, source_version, normalizer_version),
  -- Targets of the composite references below.
  CONSTRAINT source_snapshots_tenant_key UNIQUE (tenant_id, id),
  CONSTRAINT source_snapshots_source_key UNIQUE (tenant_id, source_id, id),
  CONSTRAINT source_snapshots_source_fk FOREIGN KEY (tenant_id, source_id)
    REFERENCES public.sources (tenant_id, id),
  CONSTRAINT source_snapshots_predecessor_fk FOREIGN KEY (tenant_id, source_id, predecessor_snapshot_id)
    REFERENCES public.source_snapshots (tenant_id, source_id, id),
  CONSTRAINT source_snapshots_renormalized_fk FOREIGN KEY (tenant_id, source_id, renormalized_from_snapshot_id)
    REFERENCES public.source_snapshots (tenant_id, source_id, id),
  -- Content-addressed keys under the row's own tenant and source (S04-DR-011, S04-DR-133).
  CONSTRAINT source_snapshots_raw_key_ck CHECK (raw_object_key IS NULL OR raw_object_key =
    't/' || tenant_id || '/sources/' || source_id || '/' || substr(raw_hash, 8) || '.raw.json.gz'),
  CONSTRAINT source_snapshots_normalized_key_ck CHECK (normalized_object_key IS NULL OR normalized_object_key =
    't/' || tenant_id || '/sources/' || source_id || '/' || substr(content_hash, 8) || '.norm.json.gz'),
  CONSTRAINT source_snapshots_reference_only_ck CHECK (
    storage_mode = 'FULL_SNAPSHOT' OR num_nonnulls(raw_object_key, normalized_object_key) = 0),
  CONSTRAINT source_snapshots_predecessor_self_ck CHECK (predecessor_snapshot_id <> id),
  CONSTRAINT source_snapshots_renormalized_self_ck CHECK (renormalized_from_snapshot_id <> id)
);

CREATE INDEX IF NOT EXISTS source_snapshots_latest_idx
  ON public.source_snapshots (tenant_id, source_id, source_version DESC);
CREATE INDEX IF NOT EXISTS source_snapshots_content_hash_idx
  ON public.source_snapshots (tenant_id, content_hash);

-- The current snapshot is one of the source's own (deferred: one import transaction writes both).
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
     WHERE conrelid = 'public.sources'::regclass AND conname = 'sources_current_snapshot_fk'
  ) THEN
    ALTER TABLE public.sources
      ADD CONSTRAINT sources_current_snapshot_fk FOREIGN KEY (tenant_id, id, current_snapshot_id)
        REFERENCES public.source_snapshots (tenant_id, source_id, id)
        DEFERRABLE INITIALLY DEFERRED;
  END IF;
END
$$;

-- ---------------------------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.source_clauses (
  id text NOT NULL CONSTRAINT source_clauses_id_ck CHECK (id ~ '^cls_[0-7][0-9A-HJKMNP-TV-Z]{25}$'),
  tenant_id text NOT NULL CONSTRAINT source_clauses_tenant_fk REFERENCES public.tenants (id),
  snapshot_id text NOT NULL,
  -- Denormalized for lineage queries; the snapshot reference below keeps it consistent.
  source_id text NOT NULL,
  -- Document order, 1-based.
  seq integer NOT NULL CONSTRAINT source_clauses_seq_ck CHECK (seq BETWEEN 1 AND 2000),
  -- S04-DR-032: 'id:<ID>' or 'h:<slugPath>/p<ordinal>~<hash8>', with '~n' and '.cn' suffixes.
  anchor text NOT NULL CONSTRAINT source_clauses_anchor_ck CHECK (
    anchor ~ '^(id|h):' AND char_length(anchor) <= 512),
  -- S04-DR-033: 'id:<ID>' or 'ln:<anchor>@v<version>'.
  lineage_key text NOT NULL CONSTRAINT source_clauses_lineage_ck CHECK (
    lineage_key ~ '^(id|ln):' AND char_length(lineage_key) <= 512),
  explicit_clause_id text
    CONSTRAINT source_clauses_explicit_id_ck CHECK (char_length(explicit_clause_id) BETWEEN 1 AND 64),
  -- Normalized heading texts, outermost first (CONFIDENTIAL).
  heading_path text[] NOT NULL CONSTRAINT source_clauses_heading_path_ck CHECK (
    cardinality(heading_path) <= 6 AND array_position(heading_path, NULL) IS NULL),
  -- Position within its section, 1-based.
  ordinal integer NOT NULL CONSTRAINT source_clauses_ordinal_ck CHECK (ordinal BETWEEN 1 AND 2000),
  structure_kind text NOT NULL CONSTRAINT source_clauses_structure_ck CHECK (structure_kind IN (
    'HEADING_SECTION', 'PARAGRAPH', 'LIST_ITEM', 'TABLE_ROW', 'CONTINUATION')),
  block_ids text[] NOT NULL CONSTRAINT source_clauses_block_ids_ck CHECK (
    cardinality(block_ids) BETWEEN 1 AND 5000 AND array_position(block_ids, NULL) IS NULL),
  -- ClauseSpan[]: block IDs and UTF-16 offsets.
  spans jsonb NOT NULL CONSTRAINT source_clauses_spans_ck CHECK (
    jsonb_typeof(spans) = 'array' AND jsonb_array_length(spans) BETWEEN 1 AND 5000),
  -- R2 upload coordinates: {page, bbox?} or {paragraphIndex}.
  coordinates jsonb CONSTRAINT source_clauses_coordinates_ck CHECK (jsonb_typeof(coordinates) = 'object'),
  -- Verbatim clause text (CONFIDENTIAL); NULL in REFERENCE_ONLY mode or once purged (R2).
  text text CONSTRAINT source_clauses_text_ck CHECK (char_length(text) <= 20000),
  -- In UTF-16 code units.
  text_length integer NOT NULL CONSTRAINT source_clauses_text_length_ck CHECK (text_length BETWEEN 0 AND 20000),
  content_hash text NOT NULL
    CONSTRAINT source_clauses_content_hash_ck CHECK (content_hash ~ '^sha256:[0-9a-f]{64}$'),
  loose_hash text NOT NULL CONSTRAINT source_clauses_loose_hash_ck CHECK (loose_hash ~ '^sha256:[0-9a-f]{64}$'),
  operative_hint text NOT NULL CONSTRAINT source_clauses_operative_hint_ck
    CHECK (operative_hint IN ('OPERATIVE', 'INFORMATIVE', 'UNKNOWN')),
  -- Lineage against the predecessor snapshot (S04-DR-040, S04-DR-041); REMOVED lives in diffs only.
  predecessor_clause_id text,
  match_kind text CONSTRAINT source_clauses_match_kind_ck CHECK (match_kind IN (
    'UNCHANGED', 'EDITORIAL', 'MODIFIED', 'MOVED', 'MODIFIED_MOVED', 'ADDED', 'SPLIT', 'MERGED')),
  match_similarity numeric(4, 3) CONSTRAINT source_clauses_similarity_ck CHECK (match_similarity BETWEEN 0 AND 1),
  text_change text CONSTRAINT source_clauses_text_change_ck CHECK (text_change IN ('NONE', 'FORMAT_ONLY', 'WORDING')),
  created_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT source_clauses_pkey PRIMARY KEY (id),
  CONSTRAINT source_clauses_anchor_key UNIQUE (tenant_id, snapshot_id, anchor),
  CONSTRAINT source_clauses_seq_key UNIQUE (tenant_id, snapshot_id, seq),
  CONSTRAINT source_clauses_lineage_key UNIQUE (tenant_id, snapshot_id, lineage_key),
  -- Target of the predecessor reference and of ledger rows (later migrations).
  CONSTRAINT source_clauses_tenant_key UNIQUE (tenant_id, id),
  CONSTRAINT source_clauses_source_key UNIQUE (tenant_id, source_id, id),
  CONSTRAINT source_clauses_snapshot_fk FOREIGN KEY (tenant_id, source_id, snapshot_id)
    REFERENCES public.source_snapshots (tenant_id, source_id, id),
  CONSTRAINT source_clauses_predecessor_fk FOREIGN KEY (tenant_id, source_id, predecessor_clause_id)
    REFERENCES public.source_clauses (tenant_id, source_id, id),
  CONSTRAINT source_clauses_predecessor_self_ck CHECK (predecessor_clause_id <> id),
  -- A matched clause names its predecessor and how its text changed; an ADDED one has neither.
  CONSTRAINT source_clauses_match_ck CHECK (
    CASE
      WHEN predecessor_clause_id IS NOT NULL THEN
        match_kind IS NOT NULL AND match_kind <> 'ADDED' AND text_change IS NOT NULL
      ELSE match_kind IS NULL OR match_kind = 'ADDED'
    END),
  CONSTRAINT source_clauses_similarity_match_ck CHECK (match_similarity IS NULL OR predecessor_clause_id IS NOT NULL)
);

CREATE INDEX IF NOT EXISTS source_clauses_lineage_idx
  ON public.source_clauses (tenant_id, source_id, lineage_key);

-- ---------------------------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.source_sync_state (
  source_id text NOT NULL,
  tenant_id text NOT NULL CONSTRAINT source_sync_state_tenant_fk REFERENCES public.tenants (id),
  status text NOT NULL DEFAULT 'HEALTHY' CONSTRAINT source_sync_state_status_ck CHECK (status IN (
    'HEALTHY', 'CHECK_PENDING', 'RETRYING', 'FAILED', 'ACCESS_LOST', 'SOURCE_REMOVED', 'DISABLED')),
  -- Monotonic: detection is a conditional update on latest_known_version < observed (S04-DR-074).
  latest_known_version integer NOT NULL CONSTRAINT source_sync_state_known_version_ck CHECK (latest_known_version >= 1),
  latest_known_edited_at timestamptz,
  latest_known_detected_at timestamptz,
  latest_known_observed_via text CONSTRAINT source_sync_state_observed_via_ck
    CHECK (latest_known_observed_via IN ('PRODUCT_EVENT', 'RECONCILIATION', 'MANUAL_REFRESH', 'IMPORT')),
  last_check_at timestamptz,
  last_check_via text CONSTRAINT source_sync_state_check_via_ck
    CHECK (last_check_via IN ('PRODUCT_EVENT', 'RECONCILIATION', 'MANUAL_REFRESH', 'IMPORT')),
  last_successful_check_at timestamptz,
  last_event_received_at timestamptz,
  last_event_version integer CONSTRAINT source_sync_state_event_version_ck CHECK (last_event_version >= 1),
  next_check_at timestamptz NOT NULL,
  check_interval_seconds integer NOT NULL DEFAULT 900
    CONSTRAINT source_sync_state_interval_ck CHECK (check_interval_seconds BETWEEN 300 AND 86400),
  consecutive_failures integer NOT NULL DEFAULT 0
    CONSTRAINT source_sync_state_failures_ck CHECK (consecutive_failures >= 0),
  last_failure_reason text CONSTRAINT source_sync_state_failure_reason_ck CHECK (last_failure_reason IN (
    'SOURCE_UNAVAILABLE', 'RATE_LIMITED_PERSISTENT', 'APP_ACCESS_LOST', 'SOURCE_TRASHED',
    'SOURCE_DELETED', 'INVALID_RESPONSE', 'DEPENDENCY_UNAVAILABLE')),
  last_failure_at timestamptz,
  updated_at timestamptz NOT NULL DEFAULT now(),
  revision bigint NOT NULL DEFAULT 1 CONSTRAINT source_sync_state_revision_ck CHECK (revision >= 1),
  CONSTRAINT source_sync_state_pkey PRIMARY KEY (source_id),
  CONSTRAINT source_sync_state_source_fk FOREIGN KEY (tenant_id, source_id)
    REFERENCES public.sources (tenant_id, id),
  CONSTRAINT source_sync_state_failure_ck CHECK (
    (last_failure_reason IS NULL) = (last_failure_at IS NULL))
);

CREATE INDEX IF NOT EXISTS source_sync_state_status_idx ON public.source_sync_state (tenant_id, status);
CREATE INDEX IF NOT EXISTS source_sync_state_due_idx ON public.source_sync_state (tenant_id, next_check_at)
  WHERE status <> 'DISABLED';

-- ---------------------------------------------------------------------------------------------
SELECT kernel.apply_tenant_rls('public.sources');
SELECT kernel.apply_tenant_rls('public.source_snapshots');
SELECT kernel.apply_tenant_rls('public.source_clauses');
SELECT kernel.apply_tenant_rls('public.source_sync_state');

REVOKE ALL ON public.sources, public.source_snapshots, public.source_clauses,
  public.source_sync_state FROM pos_app;

-- Snapshots and clauses: insert and read only (class I, S04-DR-013, INV-02).
SELECT kernel.apply_insert_only('public.source_snapshots');
SELECT kernel.apply_insert_only('public.source_clauses');

-- Sources and sync state (class M, no DELETE). Identity, type and key columns are never updated.
GRANT SELECT, INSERT ON public.sources, public.source_sync_state TO pos_app;
GRANT UPDATE (confluence_space_id, confluence_space_key, url, title, status, current_snapshot_id,
  latest_imported_version, clause_id_pattern, duplicate_status, duplicate_of_source_id, updated_at,
  revision) ON public.sources TO pos_app;
GRANT UPDATE (status, latest_known_version, latest_known_edited_at, latest_known_detected_at,
  latest_known_observed_via, last_check_at, last_check_via, last_successful_check_at,
  last_event_received_at, last_event_version, next_check_at, check_interval_seconds,
  consecutive_failures, last_failure_reason, last_failure_at, updated_at, revision)
  ON public.source_sync_state TO pos_app;

SELECT kernel.set_mutability('public.sources', 'M');
SELECT kernel.set_mutability('public.source_sync_state', 'M');
