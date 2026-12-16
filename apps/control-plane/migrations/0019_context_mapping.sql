-- 0019_context_mapping
-- Subject mappings (S05 design §3.4, IF-17; S05-DR-050 – -057): versioned rows mapping an external
-- value to a canonical subject over a half-open interval [valid_from, valid_until). Content never
-- changes: an edit inserts the next version of the lineage and closes the prior interval, so
-- pos_app may update only status, conflict status, the interval end and updated_at
-- (S05-DR-174). Separation of duties on review is the application's (IF-09), not a CHECK.
-- Idempotent DDL only.

SET LOCAL lock_timeout = '5s';
SET LOCAL statement_timeout = '5min';

CREATE TABLE IF NOT EXISTS public.subject_mappings (
  id text NOT NULL CONSTRAINT subject_mappings_id_ck CHECK (id ~ '^smp_[0-7][0-9A-HJKMNP-TV-Z]{25}$'),
  tenant_id text NOT NULL CONSTRAINT subject_mappings_tenant_fk REFERENCES public.tenants (id),
  -- The first version's id; groups the versions of one mapping.
  lineage_id text NOT NULL
    CONSTRAINT subject_mappings_lineage_ck CHECK (lineage_id ~ '^smp_[0-7][0-9A-HJKMNP-TV-Z]{25}$'),
  version integer NOT NULL DEFAULT 1 CONSTRAINT subject_mappings_version_ck CHECK (version >= 1),
  supersedes_id text,
  canonical_kind text NOT NULL
    CONSTRAINT subject_mappings_kind_ck CHECK (canonical_kind IN ('SUPPLIER', 'SUPPLIER_SITE',
      'RECEIVING_PLANT', 'COMPONENT', 'COMPONENT_REVISION', 'COMPONENT_FAMILY',
      'MANUFACTURING_PROCESS', 'SUBJECT')),
  -- COMPONENT_REVISION uses <component>/<rev>, e.g. BRK-17/C.
  canonical_id text NOT NULL
    CONSTRAINT subject_mappings_canonical_id_ck CHECK (canonical_id ~ '^[A-Za-z0-9][A-Za-z0-9._/-]{0,127}$'),
  external_system text NOT NULL
    CONSTRAINT subject_mappings_system_ck CHECK (
      external_system IN ('JIRA', 'CONFLUENCE', 'TEAMWORK_GRAPH', 'EXTERNAL')),
  external_ref_type text NOT NULL
    CONSTRAINT subject_mappings_ref_type_ck CHECK (external_ref_type IN ('JIRA_FIELD_VALUE',
      'JIRA_ISSUE', 'JIRA_COMPONENT', 'CONFLUENCE_PAGE', 'GRAPH_ARI', 'EXTERNAL_ID')),
  -- e.g. customfield_10042 (S05-DR-071).
  external_field_key text
    CONSTRAINT subject_mappings_field_key_ck CHECK (
      external_field_key ~ '^(customfield_[0-9]{1,10}|[a-z][a-zA-Z]{1,40})$'),
  -- INTERNAL; as the source carries it.
  external_value text NOT NULL
    CONSTRAINT subject_mappings_value_ck CHECK (char_length(external_value) BETWEEN 1 AND 512),
  -- ASCII whitespace trimmed, case preserved (S05-DR-052).
  external_value_norm text NOT NULL,
  mapping_method text NOT NULL
    CONSTRAINT subject_mappings_method_ck CHECK (
      mapping_method IN ('STABLE_ID_EXACT', 'REVIEWED_MAPPING', 'UNREVIEWED_CANDIDATE')),
  suggested_by text
    CONSTRAINT subject_mappings_suggested_by_ck CHECK (suggested_by IN ('AI', 'FUZZY_MATCH', 'USER', 'BINDING')),
  -- Candidates only; informational, never establishes anything (S05-DR-051).
  similarity numeric(4, 3)
    CONSTRAINT subject_mappings_similarity_ck CHECK (similarity BETWEEN 0 AND 1),
  rationale text
    CONSTRAINT subject_mappings_rationale_ck CHECK (char_length(rationale) BETWEEN 10 AND 2000),
  proposed_by text NOT NULL
    CONSTRAINT subject_mappings_proposed_by_ck CHECK (proposed_by ~ '^(user|agent|app|job):' AND length(proposed_by) <= 400),
  proposed_at timestamptz NOT NULL,
  reviewed_by text
    CONSTRAINT subject_mappings_reviewed_by_ck CHECK (reviewed_by ~ '^(user|agent|app|job):' AND length(reviewed_by) <= 400),
  reviewed_at timestamptz,
  valid_from timestamptz NOT NULL,
  valid_until timestamptz,
  status text NOT NULL DEFAULT 'ACTIVE'
    CONSTRAINT subject_mappings_status_ck CHECK (
      status IN ('PENDING_REVIEW', 'ACTIVE', 'REJECTED', 'SUPERSEDED', 'RETIRED')),
  conflict_status text NOT NULL DEFAULT 'NONE'
    CONSTRAINT subject_mappings_conflict_ck CHECK (
      conflict_status IN ('NONE', 'CONFLICT_DETECTED', 'CONFLICT_RESOLVED')),
  data_origin text NOT NULL DEFAULT 'LIVE'
    CONSTRAINT subject_mappings_data_origin_ck CHECK (
      data_origin IN ('LIVE', 'SYNTHETIC', 'SANDBOX', 'RETROSPECTIVE')),
  namespace text CONSTRAINT subject_mappings_namespace_ck CHECK (namespace ~ '^demo:[a-z0-9-]{1,40}$'),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT subject_mappings_pkey PRIMARY KEY (id),
  CONSTRAINT subject_mappings_tenant_key UNIQUE (tenant_id, id),
  CONSTRAINT subject_mappings_lineage_version_key UNIQUE (tenant_id, lineage_id, version),
  CONSTRAINT subject_mappings_lineage_fk FOREIGN KEY (tenant_id, lineage_id)
    REFERENCES public.subject_mappings (tenant_id, id),
  CONSTRAINT subject_mappings_supersedes_fk FOREIGN KEY (tenant_id, supersedes_id)
    REFERENCES public.subject_mappings (tenant_id, id),
  -- Half-open; an empty interval is refused.
  CONSTRAINT subject_mappings_interval_ck CHECK (valid_until > valid_from),
  CONSTRAINT subject_mappings_norm_ck CHECK (
    external_value_norm = btrim(external_value, E' \t\n\f\r') AND external_value_norm <> ''),
  -- The first version starts its lineage; later ones supersede a version.
  CONSTRAINT subject_mappings_lineage_start_ck CHECK (
    (version = 1) = (supersedes_id IS NULL) AND (version > 1 OR lineage_id = id)),
  -- A reviewed mapping in force names its reviewer and rationale (S05-DR-053).
  CONSTRAINT subject_mappings_review_ck CHECK (
    mapping_method <> 'REVIEWED_MAPPING' OR status IN ('PENDING_REVIEW', 'REJECTED')
    OR (reviewed_by IS NOT NULL AND reviewed_at IS NOT NULL AND rationale IS NOT NULL)),
  CONSTRAINT subject_mappings_reviewed_pair_ck CHECK ((reviewed_by IS NULL) = (reviewed_at IS NULL)),
  CONSTRAINT subject_mappings_similarity_candidate_ck CHECK (
    similarity IS NULL OR mapping_method = 'UNREVIEWED_CANDIDATE')
);

-- One establishing mapping in force per external value and canonical subject.
CREATE UNIQUE INDEX IF NOT EXISTS ux_smp_active_exact
  ON public.subject_mappings (tenant_id, canonical_kind, external_system, external_ref_type,
    coalesce(external_field_key, ''), external_value_norm, canonical_id)
  WHERE status = 'ACTIVE' AND mapping_method <> 'UNREVIEWED_CANDIDATE';
CREATE INDEX IF NOT EXISTS ix_smp_lookup
  ON public.subject_mappings (tenant_id, canonical_kind, external_system, external_value_norm)
  WHERE status IN ('ACTIVE', 'PENDING_REVIEW');
CREATE INDEX IF NOT EXISTS ix_smp_canonical
  ON public.subject_mappings (tenant_id, canonical_kind, canonical_id)
  WHERE status = 'ACTIVE';

SELECT kernel.apply_tenant_rls('public.subject_mappings');

REVOKE ALL ON public.subject_mappings FROM pos_app;
GRANT SELECT, INSERT ON public.subject_mappings TO pos_app;
GRANT UPDATE (status, conflict_status, valid_until, updated_at) ON public.subject_mappings TO pos_app;
SELECT kernel.set_mutability('public.subject_mappings', 'M');
