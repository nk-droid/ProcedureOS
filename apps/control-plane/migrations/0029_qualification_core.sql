-- 0029_qualification_core
-- S13 qualification core (design §3.1, §3.3, §3.4; T13-003; QLF-001, QLF-003, BND-003,
-- S13-DR-001, -039, -045, -051, -054): scope versions (class I), qualification records and their
-- restrictions (class M). Records and restrictions change only their named mutable columns; a
-- trigger raises VERSION_IMMUTABLE (SQLSTATE P0901) for any other change and for DELETE. A btree_gist
-- exclusion constraint rejects two effective, unsuperseded live records with overlapping intervals
-- for one scope identity and authority mode (S13-AC-047); a partial unique index keeps one current
-- live record per identity and mode; one record per decision revision (S13-DR-045). Child rows
-- reference their parent by (tenant_id, id), so no row can point at another tenant's. pos_app never
-- deletes. Findings, effectiveness, external applications and requalification cases are deferred
-- with their tasks (PRG-DEC-02). Idempotent DDL only.

SET LOCAL lock_timeout = '5s';
SET LOCAL statement_timeout = '5min';

-- Trusted extension since PG 13: created without superuser.
CREATE EXTENSION IF NOT EXISTS btree_gist;

CREATE SCHEMA IF NOT EXISTS qualification;
GRANT USAGE ON SCHEMA qualification TO pos_app;

-- ---------------------------------------------------------------------------------------------
-- qualification_scopes (I) — design §3.1. A review transition inserts a new version row.
CREATE TABLE IF NOT EXISTS public.qualification_scopes (
  id text NOT NULL
    CONSTRAINT qualification_scopes_id_ck CHECK (id ~ '^qsc_[0-7][0-9A-HJKMNP-TV-Z]{25}$'),
  tenant_id text NOT NULL CONSTRAINT qualification_scopes_tenant_fk REFERENCES public.tenants (id),
  scope_identity_key text NOT NULL
    CONSTRAINT qualification_scopes_identity_ck CHECK (scope_identity_key ~ '^sha256:[0-9a-f]{64}$'),
  scope_hash text NOT NULL
    CONSTRAINT qualification_scopes_hash_ck CHECK (scope_hash ~ '^sha256:[0-9a-f]{64}$'),
  version_no integer NOT NULL DEFAULT 1 CONSTRAINT qualification_scopes_version_ck CHECK (version_no >= 1),
  supersedes_scope_id text,
  supplier_legal_entity_id text
    CONSTRAINT qualification_scopes_supplier_ck CHECK (length(supplier_legal_entity_id) BETWEEN 1 AND 128),
  supplier_site_id text
    CONSTRAINT qualification_scopes_site_ck CHECK (length(supplier_site_id) BETWEEN 1 AND 128),
  receiving_plant_id text
    CONSTRAINT qualification_scopes_plant_ck CHECK (length(receiving_plant_id) BETWEEN 1 AND 128),
  subject_kind text NOT NULL CONSTRAINT qualification_scopes_subject_kind_ck
    CHECK (subject_kind IN ('COMPONENT_REVISION', 'COMPONENT_FAMILY', 'MANUFACTURING_PROCESS')),
  subject_id text CONSTRAINT qualification_scopes_subject_ck CHECK (length(subject_id) BETWEEN 1 AND 128),
  subject_revision text
    CONSTRAINT qualification_scopes_subject_revision_ck CHECK (length(subject_revision) BETWEEN 1 AND 128),
  controlled_revision text
    CONSTRAINT qualification_scopes_controlled_revision_ck CHECK (length(controlled_revision) BETWEEN 1 AND 128),
  membership_revision integer
    CONSTRAINT qualification_scopes_membership_revision_ck CHECK (membership_revision >= 1),
  membership_rules jsonb
    CONSTRAINT qualification_scopes_membership_rules_ck CHECK (jsonb_typeof(membership_rules) = 'object'),
  membership_rules_hash text
    CONSTRAINT qualification_scopes_membership_hash_ck CHECK (membership_rules_hash ~ '^sha256:[0-9a-f]{64}$'),
  resolution_status text NOT NULL CONSTRAINT qualification_scopes_resolution_status_ck
    CHECK (resolution_status IN ('RESOLVED', 'AMBIGUOUS', 'UNRESOLVED')),
  resolution jsonb NOT NULL
    CONSTRAINT qualification_scopes_resolution_ck CHECK (jsonb_typeof(resolution) = 'object'),
  review_status text NOT NULL CONSTRAINT qualification_scopes_review_status_ck
    CHECK (review_status IN ('AUTO_RESOLVED', 'PROPOSED', 'APPROVED', 'REJECTED')),
  proposed_by jsonb CONSTRAINT qualification_scopes_proposed_by_ck CHECK (jsonb_typeof(proposed_by) = 'object'),
  reviewed_by jsonb CONSTRAINT qualification_scopes_reviewed_by_ck CHECK (jsonb_typeof(reviewed_by) = 'object'),
  review_reason text
    CONSTRAINT qualification_scopes_review_reason_ck CHECK (length(review_reason) BETWEEN 10 AND 2000),
  external_refs jsonb NOT NULL DEFAULT '[]'
    CONSTRAINT qualification_scopes_external_refs_ck CHECK (jsonb_typeof(external_refs) = 'array'),
  -- R1: the context snapshot the scope version was read from (PRG-DEC-02).
  source_snapshot_id text CONSTRAINT qualification_scopes_snapshot_ck
    CHECK (source_snapshot_id ~ '^css_[0-7][0-9A-HJKMNP-TV-Z]{25}$'),
  run_id text CONSTRAINT qualification_scopes_run_ck CHECK (run_id ~ '^run_[0-7][0-9A-HJKMNP-TV-Z]{25}$'),
  created_by jsonb NOT NULL
    CONSTRAINT qualification_scopes_created_by_ck CHECK (jsonb_typeof(created_by) = 'object'),
  data_origin text NOT NULL CONSTRAINT qualification_scopes_data_origin_ck
    CHECK (data_origin IN ('LIVE', 'SYNTHETIC', 'SANDBOX', 'RETROSPECTIVE')),
  namespace text CONSTRAINT qualification_scopes_namespace_ck CHECK (length(namespace) <= 64),
  created_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT qualification_scopes_pk PRIMARY KEY (id),
  CONSTRAINT qualification_scopes_tenant_id_uq UNIQUE (tenant_id, id),
  CONSTRAINT qualification_scopes_supersedes_fk FOREIGN KEY (tenant_id, supersedes_scope_id)
    REFERENCES public.qualification_scopes (tenant_id, id),
  CONSTRAINT qualification_scopes_resolved_ck CHECK (resolution_status <> 'RESOLVED' OR (
    supplier_legal_entity_id IS NOT NULL AND supplier_site_id IS NOT NULL
    AND receiving_plant_id IS NOT NULL AND subject_id IS NOT NULL)),
  CONSTRAINT qualification_scopes_component_revision_ck CHECK (
    subject_kind <> 'COMPONENT_REVISION' OR resolution_status <> 'RESOLVED'
    OR subject_revision IS NOT NULL),
  CONSTRAINT qualification_scopes_broad_ck CHECK (
    subject_kind = 'COMPONENT_REVISION' OR review_status <> 'APPROVED' OR (
      controlled_revision IS NOT NULL AND membership_revision IS NOT NULL
      AND membership_rules IS NOT NULL))
);

CREATE INDEX IF NOT EXISTS qualification_scopes_identity_idx
  ON public.qualification_scopes (tenant_id, scope_identity_key, version_no DESC);
CREATE INDEX IF NOT EXISTS qualification_scopes_hash_idx
  ON public.qualification_scopes (tenant_id, scope_hash);
CREATE INDEX IF NOT EXISTS qualification_scopes_supplier_idx
  ON public.qualification_scopes (tenant_id, supplier_legal_entity_id, supplier_site_id);
CREATE INDEX IF NOT EXISTS qualification_scopes_subject_idx
  ON public.qualification_scopes (tenant_id, subject_kind, subject_id, subject_revision);

-- ---------------------------------------------------------------------------------------------
-- qualification_records (M) — design §3.3
CREATE TABLE IF NOT EXISTS public.qualification_records (
  id text NOT NULL
    CONSTRAINT qualification_records_id_ck CHECK (id ~ '^qlr_[0-7][0-9A-HJKMNP-TV-Z]{25}$'),
  tenant_id text NOT NULL CONSTRAINT qualification_records_tenant_fk REFERENCES public.tenants (id),
  scope_id text NOT NULL,
  scope_hash text NOT NULL
    CONSTRAINT qualification_records_scope_hash_ck CHECK (scope_hash ~ '^sha256:[0-9a-f]{64}$'),
  scope_identity_key text NOT NULL
    CONSTRAINT qualification_records_identity_ck CHECK (scope_identity_key ~ '^sha256:[0-9a-f]{64}$'),
  procedure_version_id text NOT NULL CONSTRAINT qualification_records_version_ck
    CHECK (procedure_version_id ~ '^pv_[0-7][0-9A-HJKMNP-TV-Z]{25}$'),
  run_id text NOT NULL
    CONSTRAINT qualification_records_run_ck CHECK (run_id ~ '^run_[0-7][0-9A-HJKMNP-TV-Z]{25}$'),
  decision_id text NOT NULL
    CONSTRAINT qualification_records_decision_ck CHECK (decision_id ~ '^dec_[0-7][0-9A-HJKMNP-TV-Z]{25}$'),
  decision_revision integer NOT NULL
    CONSTRAINT qualification_records_decision_revision_ck CHECK (decision_revision >= 0),
  obligation_revision integer NOT NULL
    CONSTRAINT qualification_records_obligation_revision_ck CHECK (obligation_revision >= 0),
  decision_step_id text NOT NULL
    CONSTRAINT qualification_records_step_ck CHECK (decision_step_id ~ '^stp_[0-7][0-9A-HJKMNP-TV-Z]{25}$'),
  route text NOT NULL CONSTRAINT qualification_records_route_ck
    CHECK (route ~ '^[A-Za-z][A-Za-z0-9_]*$' AND length(route) <= 64),
  disposition text NOT NULL CONSTRAINT qualification_records_disposition_ck CHECK (disposition IN (
    'QUALIFIED', 'QUALIFIED_WITH_RESTRICTIONS', 'ON_HOLD', 'SUSPENDED', 'EXPIRED', 'REVOKED')),
  prior_disposition text CONSTRAINT qualification_records_prior_disposition_ck CHECK (prior_disposition IN (
    'QUALIFIED', 'QUALIFIED_WITH_RESTRICTIONS', 'ON_HOLD', 'SUSPENDED', 'EXPIRED', 'REVOKED')),
  disposition_reason text
    CONSTRAINT qualification_records_reason_ck CHECK (length(disposition_reason) BETWEEN 1 AND 4000),
  issued_at timestamptz NOT NULL,
  effective_from timestamptz NOT NULL,
  valid_until timestamptz,
  effective_until timestamptz,
  is_current boolean NOT NULL DEFAULT true,
  supersedes_record_id text,
  superseded_by_record_id text,
  restriction_policy_ref text
    CONSTRAINT qualification_records_policy_ref_ck CHECK (length(restriction_policy_ref) <= 200),
  authority_mode text NOT NULL CONSTRAINT qualification_records_authority_mode_ck
    CHECK (authority_mode IN ('INTERNAL_RECORD', 'EXTERNAL_SYSTEM')),
  authority jsonb NOT NULL
    CONSTRAINT qualification_records_authority_ck CHECK (jsonb_typeof(authority) = 'object'),
  external_status text NOT NULL CONSTRAINT qualification_records_external_status_ck
    CHECK (external_status IN ('NOT_APPLICABLE', 'PENDING', 'ACKNOWLEDGED', 'FAILED', 'UNKNOWN')),
  external_last_confirmed_at timestamptz,
  current_application_id text CONSTRAINT qualification_records_application_ck
    CHECK (current_application_id ~ '^xap_[0-7][0-9A-HJKMNP-TV-Z]{25}$'),
  evidence_bundle_hash text NOT NULL
    CONSTRAINT qualification_records_bundle_ck CHECK (evidence_bundle_hash ~ '^sha256:[0-9a-f]{64}$'),
  evidence_assessment_ids text[] NOT NULL DEFAULT '{}',
  approval_ids text[] NOT NULL DEFAULT '{}',
  finding_refs jsonb NOT NULL DEFAULT '[]'
    CONSTRAINT qualification_records_finding_refs_ck CHECK (jsonb_typeof(finding_refs) = 'array'),
  decision_basis jsonb NOT NULL
    CONSTRAINT qualification_records_basis_ck CHECK (jsonb_typeof(decision_basis) = 'object'),
  decision_basis_hash text NOT NULL
    CONSTRAINT qualification_records_basis_hash_ck CHECK (decision_basis_hash ~ '^sha256:[0-9a-f]{64}$'),
  -- The exact checkDisposition input, so QualificationGateway re-checks the same facts (S13-DR-033).
  disposition_input jsonb NOT NULL
    CONSTRAINT qualification_records_input_ck CHECK (jsonb_typeof(disposition_input) = 'object'),
  decided_by jsonb NOT NULL
    CONSTRAINT qualification_records_decided_by_ck CHECK (jsonb_typeof(decided_by) = 'object'),
  requalification_case_id text CONSTRAINT qualification_records_case_ck
    CHECK (requalification_case_id ~ '^rqc_[0-7][0-9A-HJKMNP-TV-Z]{25}$'),
  sandbox boolean NOT NULL DEFAULT false,
  data_origin text NOT NULL CONSTRAINT qualification_records_data_origin_ck
    CHECK (data_origin IN ('LIVE', 'SYNTHETIC', 'SANDBOX', 'RETROSPECTIVE')),
  namespace text CONSTRAINT qualification_records_namespace_ck CHECK (length(namespace) <= 64),
  revision integer NOT NULL DEFAULT 1 CONSTRAINT qualification_records_revision_ck CHECK (revision >= 1),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT qualification_records_pk PRIMARY KEY (id),
  CONSTRAINT qualification_records_tenant_id_uq UNIQUE (tenant_id, id),
  CONSTRAINT qualification_records_scope_fk FOREIGN KEY (tenant_id, scope_id)
    REFERENCES public.qualification_scopes (tenant_id, id),
  CONSTRAINT qualification_records_supersedes_fk FOREIGN KEY (tenant_id, supersedes_record_id)
    REFERENCES public.qualification_records (tenant_id, id),
  CONSTRAINT qualification_records_superseded_by_fk FOREIGN KEY (tenant_id, superseded_by_record_id)
    REFERENCES public.qualification_records (tenant_id, id),
  -- S13-DR-045: one record per decision revision.
  CONSTRAINT qualification_records_decision_uq UNIQUE (tenant_id, decision_id, decision_revision),
  CONSTRAINT qualification_records_validity_ck
    CHECK (valid_until IS NULL OR valid_until > effective_from),
  CONSTRAINT qualification_records_effective_until_ck
    CHECK (effective_until IS NULL OR effective_until >= effective_from),
  -- A restricted record always expires (S13-DR-037).
  CONSTRAINT qualification_records_restricted_expires_ck
    CHECK (disposition <> 'QUALIFIED_WITH_RESTRICTIONS' OR valid_until IS NOT NULL),
  CONSTRAINT qualification_records_sandbox_ck CHECK (sandbox = (data_origin = 'SANDBOX')),
  CONSTRAINT qualification_records_internal_status_ck
    CHECK (authority_mode <> 'INTERNAL_RECORD' OR external_status = 'NOT_APPLICABLE'),
  -- S13-DR-039: no two effective live records overlap for one identity and authority mode.
  CONSTRAINT qualification_records_overlap_ex EXCLUDE USING gist (
    tenant_id WITH =,
    scope_identity_key WITH =,
    authority_mode WITH =,
    tstzrange(effective_from, coalesce(effective_until, valid_until, 'infinity'::timestamptz)) WITH &&
  ) WHERE (superseded_by_record_id IS NULL AND NOT sandbox AND disposition <> 'REVOKED')
);

CREATE UNIQUE INDEX IF NOT EXISTS qualification_records_current_uq
  ON public.qualification_records (tenant_id, scope_identity_key, authority_mode)
  WHERE is_current AND NOT sandbox;
CREATE INDEX IF NOT EXISTS qualification_records_identity_current_idx
  ON public.qualification_records (tenant_id, scope_identity_key) WHERE is_current;
CREATE INDEX IF NOT EXISTS qualification_records_run_idx
  ON public.qualification_records (tenant_id, run_id);
CREATE INDEX IF NOT EXISTS qualification_records_expiry_idx
  ON public.qualification_records (tenant_id, valid_until)
  WHERE is_current AND disposition IN ('QUALIFIED', 'QUALIFIED_WITH_RESTRICTIONS');
CREATE INDEX IF NOT EXISTS qualification_records_disposition_idx
  ON public.qualification_records (tenant_id, disposition, updated_at DESC);

-- ---------------------------------------------------------------------------------------------
-- qualification_restrictions (M) — design §3.4
CREATE TABLE IF NOT EXISTS public.qualification_restrictions (
  id text NOT NULL
    CONSTRAINT qualification_restrictions_id_ck CHECK (id ~ '^qrs_[0-7][0-9A-HJKMNP-TV-Z]{25}$'),
  tenant_id text NOT NULL CONSTRAINT qualification_restrictions_tenant_fk REFERENCES public.tenants (id),
  record_id text NOT NULL,
  ordinal integer NOT NULL CONSTRAINT qualification_restrictions_ordinal_ck CHECK (ordinal >= 0),
  kind text NOT NULL CONSTRAINT qualification_restrictions_kind_ck CHECK (kind IN (
    'PERMITTED_USE', 'RECEIVING_INSPECTION_REQUIRED', 'NAMED_QUALITY_OWNER', 'QUANTITY_LIMIT',
    'LOT_LIMIT', 'EFFECTIVENESS_FOLLOW_UP', 'CUSTOM_TYPED')),
  parameters jsonb NOT NULL CONSTRAINT qualification_restrictions_parameters_ck
    CHECK (jsonb_typeof(parameters) = 'object' AND parameters ->> 'kind' = kind),
  policy_rule_ref text NOT NULL
    CONSTRAINT qualification_restrictions_rule_ref_ck CHECK (length(policy_rule_ref) BETWEEN 1 AND 200),
  is_condition boolean NOT NULL DEFAULT false,
  condition_obligation_id text CONSTRAINT qualification_restrictions_obligation_ck
    CHECK (condition_obligation_id ~ '^obl_[0-7][0-9A-HJKMNP-TV-Z]{25}$'),
  owner jsonb NOT NULL CONSTRAINT qualification_restrictions_owner_ck CHECK (jsonb_typeof(owner) = 'object'),
  due_at timestamptz,
  breach_policy text CONSTRAINT qualification_restrictions_breach_ck
    CHECK (breach_policy IN ('ON_HOLD', 'REQUALIFY', 'ON_HOLD_AND_REQUALIFY', 'NOTIFY_ONLY')),
  follow_up jsonb NOT NULL DEFAULT '{}'
    CONSTRAINT qualification_restrictions_follow_up_ck CHECK (jsonb_typeof(follow_up) = 'object'),
  status text NOT NULL DEFAULT 'ACTIVE' CONSTRAINT qualification_restrictions_status_ck
    CHECK (status IN ('ACTIVE', 'SATISFIED', 'BREACHED', 'EXPIRED', 'SUPERSEDED')),
  valid_until timestamptz NOT NULL,
  status_basis jsonb
    CONSTRAINT qualification_restrictions_status_basis_ck CHECK (jsonb_typeof(status_basis) = 'object'),
  data_origin text NOT NULL CONSTRAINT qualification_restrictions_data_origin_ck
    CHECK (data_origin IN ('LIVE', 'SYNTHETIC', 'SANDBOX', 'RETROSPECTIVE')),
  namespace text CONSTRAINT qualification_restrictions_namespace_ck CHECK (length(namespace) <= 64),
  revision integer NOT NULL DEFAULT 1
    CONSTRAINT qualification_restrictions_revision_ck CHECK (revision >= 1),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT qualification_restrictions_pk PRIMARY KEY (id),
  CONSTRAINT qualification_restrictions_record_fk FOREIGN KEY (tenant_id, record_id)
    REFERENCES public.qualification_records (tenant_id, id),
  CONSTRAINT qualification_restrictions_ordinal_uq UNIQUE (tenant_id, record_id, ordinal),
  -- S13-DR-047: an ongoing condition names its obligation, due date and breach policy.
  CONSTRAINT qualification_restrictions_condition_ck CHECK (NOT is_condition OR (
    condition_obligation_id IS NOT NULL AND due_at IS NOT NULL AND breach_policy IS NOT NULL)),
  -- S13-DR-048: an effectiveness follow-up is a condition with a linked case.
  CONSTRAINT qualification_restrictions_follow_up_case_ck CHECK (kind <> 'EFFECTIVENESS_FOLLOW_UP' OR (
    is_condition AND (follow_up ? 'capaLinkId' OR follow_up ? 'jiraIssueId'))),
  CONSTRAINT qualification_restrictions_due_ck CHECK (due_at IS NULL OR due_at <= valid_until)
);

CREATE INDEX IF NOT EXISTS qualification_restrictions_record_idx
  ON public.qualification_restrictions (tenant_id, record_id);
CREATE INDEX IF NOT EXISTS qualification_restrictions_due_idx
  ON public.qualification_restrictions (tenant_id, due_at) WHERE status = 'ACTIVE' AND is_condition;

-- ---------------------------------------------------------------------------------------------
-- Guards (VERSION_IMMUTABLE, SQLSTATE P0901)

-- Records change only their lifecycle columns; a supersession link and an end are set once; a
-- superseded record never becomes current again; a restricted record is never upgraded in place
-- (S13-DR-051).
CREATE OR REPLACE FUNCTION qualification.records_guard() RETURNS trigger
LANGUAGE plpgsql SECURITY INVOKER SET search_path = pg_catalog AS $$
DECLARE
  mutable_cols constant text[] := ARRAY['disposition', 'prior_disposition', 'disposition_reason',
    'effective_until', 'is_current', 'superseded_by_record_id', 'external_status',
    'external_last_confirmed_at', 'current_application_id', 'revision', 'updated_at'];
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION USING ERRCODE = 'P0901', MESSAGE = 'VERSION_IMMUTABLE',
      DETAIL = format('qualification record %s cannot be deleted', OLD.id);
  END IF;
  IF (to_jsonb(OLD) - mutable_cols) IS DISTINCT FROM (to_jsonb(NEW) - mutable_cols) THEN
    RAISE EXCEPTION USING ERRCODE = 'P0901', MESSAGE = 'VERSION_IMMUTABLE',
      DETAIL = format('qualification record %s changes only its lifecycle columns', OLD.id);
  END IF;
  IF OLD.superseded_by_record_id IS NOT NULL
     AND NEW.superseded_by_record_id IS DISTINCT FROM OLD.superseded_by_record_id THEN
    RAISE EXCEPTION USING ERRCODE = 'P0901', MESSAGE = 'VERSION_IMMUTABLE',
      DETAIL = format('qualification record %s is already superseded', OLD.id);
  END IF;
  IF OLD.effective_until IS NOT NULL AND NEW.effective_until IS DISTINCT FROM OLD.effective_until THEN
    RAISE EXCEPTION USING ERRCODE = 'P0901', MESSAGE = 'VERSION_IMMUTABLE',
      DETAIL = format('qualification record %s already ended', OLD.id);
  END IF;
  IF NOT OLD.is_current AND NEW.is_current THEN
    RAISE EXCEPTION USING ERRCODE = 'P0901', MESSAGE = 'VERSION_IMMUTABLE',
      DETAIL = format('qualification record %s is no longer current', OLD.id);
  END IF;
  -- QUALIFIED only stays or is restored from a QUALIFIED prior disposition, never reached from a
  -- restricted record directly or by way of a hold.
  IF NEW.disposition = 'QUALIFIED' AND OLD.disposition <> 'QUALIFIED'
     AND OLD.prior_disposition IS DISTINCT FROM 'QUALIFIED' THEN
    RAISE EXCEPTION USING ERRCODE = 'P0901', MESSAGE = 'VERSION_IMMUTABLE',
      DETAIL = 'a restricted record is never upgraded in place (S13-DR-051)';
  END IF;
  RETURN NEW;
END
$$;

-- Restrictions change only their status (from ACTIVE, once), its basis and the follow-up link
-- (S13-DR-054); a new restriction never outlives its record.
CREATE OR REPLACE FUNCTION qualification.restrictions_guard() RETURNS trigger
LANGUAGE plpgsql SECURITY INVOKER SET search_path = pg_catalog AS $$
DECLARE
  mutable_cols constant text[] := ARRAY['status', 'status_basis', 'follow_up', 'revision',
    'updated_at'];
  record_valid_until timestamptz;
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION USING ERRCODE = 'P0901', MESSAGE = 'VERSION_IMMUTABLE',
      DETAIL = format('qualification restriction %s cannot be deleted', OLD.id);
  END IF;
  IF TG_OP = 'INSERT' THEN
    SELECT r.valid_until INTO record_valid_until FROM public.qualification_records r
     WHERE r.tenant_id = NEW.tenant_id AND r.id = NEW.record_id;
    IF record_valid_until IS NOT NULL AND NEW.valid_until > record_valid_until THEN
      RAISE EXCEPTION USING ERRCODE = 'P0901', MESSAGE = 'VERSION_IMMUTABLE',
        DETAIL = 'a restriction never outlives its record (S13-DR-047)';
    END IF;
    RETURN NEW;
  END IF;
  IF (to_jsonb(OLD) - mutable_cols) IS DISTINCT FROM (to_jsonb(NEW) - mutable_cols) THEN
    RAISE EXCEPTION USING ERRCODE = 'P0901', MESSAGE = 'VERSION_IMMUTABLE',
      DETAIL = format('qualification restriction %s changes only its status', OLD.id);
  END IF;
  IF NEW.status IS DISTINCT FROM OLD.status AND OLD.status <> 'ACTIVE' THEN
    RAISE EXCEPTION USING ERRCODE = 'P0901', MESSAGE = 'VERSION_IMMUTABLE',
      DETAIL = format('restriction status %s is terminal', OLD.status);
  END IF;
  RETURN NEW;
END
$$;

SELECT kernel.ensure_trigger('public.qualification_records', 'qualification_records_guard',
  'BEFORE UPDATE OR DELETE ON $table FOR EACH ROW EXECUTE FUNCTION qualification.records_guard()');
SELECT kernel.ensure_trigger('public.qualification_restrictions', 'qualification_restrictions_guard',
  'BEFORE INSERT OR UPDATE OR DELETE ON $table FOR EACH ROW EXECUTE FUNCTION qualification.restrictions_guard()');

-- ---------------------------------------------------------------------------------------------
-- RLS and grants: scopes insert-only; records and restrictions mutable without DELETE (D-04).
SELECT kernel.apply_tenant_rls('public.qualification_scopes');
SELECT kernel.apply_tenant_rls('public.qualification_records');
SELECT kernel.apply_tenant_rls('public.qualification_restrictions');

SELECT kernel.apply_insert_only('public.qualification_scopes');
SELECT kernel.apply_mutable('public.qualification_records');
SELECT kernel.apply_mutable('public.qualification_restrictions');
