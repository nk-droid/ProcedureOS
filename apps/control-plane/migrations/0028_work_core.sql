-- 0026_work_core
-- Human work (S11 design §3.1–3.4; T11-008; S11-DR-064, INV-01, INV-15, RUN-013): forms,
-- assignments, step inputs and approval records, with forced tenant RLS. Forms, step inputs and
-- approval records are insert-only for pos_app (class I); assignments are mutable without DELETE
-- (history is kept: every change of assignee inserts a new row) and a guard trigger keeps their
-- identity columns fixed and terminal rows closed. The partial unique index on open slots gives
-- activation idempotency and at most one open row per slot (a reassign closes the old row first).
-- Notifications, reminder schedules and the R2 columns (drafts, delegations) are outside the R1
-- demo cut (PRG-DEC-02) and arrive additively. Run and step references are plain IDs, not
-- foreign keys: S10 owns those tables and the gateway runs inside its transactions. Idempotent
-- DDL only.

SET LOCAL lock_timeout = '5s';
SET LOCAL statement_timeout = '5min';

CREATE SCHEMA IF NOT EXISTS work;
GRANT USAGE ON SCHEMA work TO pos_app;

-- ---------------------------------------------------------------------------------------------
-- forms (I per version) — design §3.1
CREATE TABLE IF NOT EXISTS public.forms (
  id text NOT NULL CONSTRAINT forms_id_ck CHECK (id ~ '^frm_[0-7][0-9A-HJKMNP-TV-Z]{25}$'),
  tenant_id text NOT NULL CONSTRAINT forms_tenant_fk REFERENCES public.tenants (id),
  form_key text NOT NULL CONSTRAINT forms_key_ck CHECK (char_length(form_key) BETWEEN 1 AND 256),
  form_version text NOT NULL CONSTRAINT forms_version_ck CHECK (char_length(form_version) BETWEEN 1 AND 64),
  origin text NOT NULL CONSTRAINT forms_origin_ck CHECK (origin IN ('IR_INLINE', 'LIBRARY')),
  procedure_version_id text CONSTRAINT forms_pv_ck CHECK (procedure_version_id ~ '^pv_[0-7][0-9A-HJKMNP-TV-Z]{25}$'),
  node_id text CONSTRAINT forms_node_ck CHECK (char_length(node_id) BETWEEN 1 AND 128),
  schema_version text NOT NULL DEFAULT '1' CONSTRAINT forms_schema_version_ck CHECK (schema_version = '1'),
  definition jsonb NOT NULL CONSTRAINT forms_definition_ck CHECK (jsonb_typeof(definition) = 'object'),
  definition_hash text NOT NULL CONSTRAINT forms_hash_ck CHECK (definition_hash ~ '^sha256:[0-9a-f]{64}$'),
  created_by text CONSTRAINT forms_created_by_ck CHECK (created_by ~ '^[A-Za-z0-9][A-Za-z0-9:_-]{0,127}$'),
  data_origin text NOT NULL CONSTRAINT forms_data_origin_ck
    CHECK (data_origin IN ('LIVE', 'SYNTHETIC', 'SANDBOX', 'RETROSPECTIVE')),
  namespace text CONSTRAINT forms_namespace_ck CHECK (namespace ~ '^demo:[a-z0-9-]{1,40}$'),
  created_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT forms_pkey PRIMARY KEY (id),
  CONSTRAINT forms_tenant_key UNIQUE (tenant_id, id),
  CONSTRAINT forms_version_key UNIQUE (tenant_id, form_key, form_version),
  CONSTRAINT forms_inline_ck CHECK (
    (origin = 'IR_INLINE') = (procedure_version_id IS NOT NULL AND node_id IS NOT NULL))
);

-- ---------------------------------------------------------------------------------------------
-- assignments (M) — design §3.2
CREATE TABLE IF NOT EXISTS public.assignments (
  id text NOT NULL CONSTRAINT assignments_id_ck CHECK (id ~ '^asg_[0-7][0-9A-HJKMNP-TV-Z]{25}$'),
  tenant_id text NOT NULL CONSTRAINT assignments_tenant_fk REFERENCES public.tenants (id),
  run_id text NOT NULL CONSTRAINT assignments_run_ck CHECK (run_id ~ '^run_[0-7][0-9A-HJKMNP-TV-Z]{25}$'),
  step_id text NOT NULL CONSTRAINT assignments_step_ck CHECK (step_id ~ '^stp_[0-7][0-9A-HJKMNP-TV-Z]{25}$'),
  node_id text NOT NULL CONSTRAINT assignments_node_ck CHECK (char_length(node_id) BETWEEN 1 AND 128),
  attempt integer NOT NULL CONSTRAINT assignments_attempt_ck CHECK (attempt >= 1),
  kind text NOT NULL CONSTRAINT assignments_kind_ck CHECK (kind IN ('PERFORMER', 'APPROVER')),
  slot_key text NOT NULL DEFAULT 'main' CONSTRAINT assignments_slot_ck CHECK (char_length(slot_key) BETWEEN 1 AND 64),
  stage_index integer NOT NULL DEFAULT 0 CONSTRAINT assignments_stage_ck CHECK (stage_index >= 0),
  assignee_kind text NOT NULL CONSTRAINT assignments_assignee_kind_ck CHECK (assignee_kind IN ('USER', 'POOL')),
  assignee_account_id text
    CONSTRAINT assignments_assignee_ck CHECK (assignee_account_id ~ '^[A-Za-z0-9][A-Za-z0-9:_-]{0,127}$'),
  pool_role_key text CONSTRAINT assignments_pool_role_ck CHECK (char_length(pool_role_key) BETWEEN 1 AND 64),
  pool_mapping_key text CONSTRAINT assignments_pool_mapping_ck CHECK (pool_mapping_key ~ '^[a-z][a-z0-9-]{1,63}$'),
  status text NOT NULL CONSTRAINT assignments_status_ck CHECK (status IN (
    'POOL_OPEN', 'ASSIGNED', 'CLAIMED', 'COMPLETED', 'REASSIGNED', 'CANCELLED')),
  claimed_by_account_id text
    CONSTRAINT assignments_claimed_by_ck CHECK (claimed_by_account_id ~ '^[A-Za-z0-9][A-Za-z0-9:_-]{0,127}$'),
  claimed_at timestamptz,
  due_at timestamptz,
  priority text NOT NULL DEFAULT 'NORMAL' CONSTRAINT assignments_priority_ck CHECK (priority IN ('NORMAL', 'HIGH')),
  source text NOT NULL CONSTRAINT assignments_source_ck CHECK (source IN (
    'POLICY', 'CLAIM', 'MANUAL', 'REWORK', 'REREVIEW', 'ELIGIBILITY_LOST', 'ESCALATION',
    'DELEGATION', 'RELEASE')),
  supersedes_assignment_id text
    CONSTRAINT assignments_supersedes_ck CHECK (supersedes_assignment_id ~ '^asg_[0-7][0-9A-HJKMNP-TV-Z]{25}$'),
  reason_code text CONSTRAINT assignments_reason_code_ck CHECK (char_length(reason_code) <= 64),
  reason_text text CONSTRAINT assignments_reason_text_ck CHECK (char_length(reason_text) <= 500),
  display jsonb NOT NULL CONSTRAINT assignments_display_ck CHECK (jsonb_typeof(display) = 'object'),
  step_revision_seen bigint NOT NULL CONSTRAINT assignments_step_revision_ck CHECK (step_revision_seen >= 0),
  decision_revision_at_activation integer NOT NULL
    CONSTRAINT assignments_decision_revision_ck CHECK (decision_revision_at_activation >= 0),
  closed_at timestamptz,
  closed_reason text CONSTRAINT assignments_closed_reason_ck CHECK (closed_reason IN (
    'COMPLETED', 'CANCELLED', 'REASSIGNED', 'RESOLVED_BY_OTHERS', 'RUN_TERMINAL', 'MIGRATED',
    'SKIPPED', 'WAIVED', 'REOPENED')),
  data_origin text NOT NULL CONSTRAINT assignments_data_origin_ck
    CHECK (data_origin IN ('LIVE', 'SYNTHETIC', 'SANDBOX', 'RETROSPECTIVE')),
  namespace text CONSTRAINT assignments_namespace_ck CHECK (namespace ~ '^demo:[a-z0-9-]{1,40}$'),
  sandbox boolean NOT NULL DEFAULT false,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  revision bigint NOT NULL DEFAULT 1 CONSTRAINT assignments_revision_ck CHECK (revision >= 1),
  CONSTRAINT assignments_pkey PRIMARY KEY (id),
  CONSTRAINT assignments_tenant_key UNIQUE (tenant_id, id),
  CONSTRAINT assignments_assignee_shape_ck CHECK (
    (assignee_kind = 'USER') = (assignee_account_id IS NOT NULL)
    AND (assignee_kind = 'POOL') = (pool_mapping_key IS NOT NULL)),
  CONSTRAINT assignments_claim_shape_ck CHECK (
    (claimed_by_account_id IS NULL) = (claimed_at IS NULL)
    AND (status <> 'CLAIMED' OR claimed_by_account_id IS NOT NULL)),
  CONSTRAINT assignments_closed_shape_ck CHECK (
    (status IN ('COMPLETED', 'REASSIGNED', 'CANCELLED')) = (closed_at IS NOT NULL)
    AND (closed_at IS NULL) = (closed_reason IS NULL))
);

-- ---------------------------------------------------------------------------------------------
-- step_inputs (I) — design §3.3. RESTRICTED because restricted_payload holds envelope-encrypted
-- RESTRICTED form fields.
CREATE TABLE IF NOT EXISTS public.step_inputs (
  id text NOT NULL CONSTRAINT step_inputs_id_ck CHECK (id ~ '^sin_[0-7][0-9A-HJKMNP-TV-Z]{25}$'),
  tenant_id text NOT NULL CONSTRAINT step_inputs_tenant_fk REFERENCES public.tenants (id),
  run_id text NOT NULL CONSTRAINT step_inputs_run_ck CHECK (run_id ~ '^run_[0-7][0-9A-HJKMNP-TV-Z]{25}$'),
  step_id text NOT NULL CONSTRAINT step_inputs_step_ck CHECK (step_id ~ '^stp_[0-7][0-9A-HJKMNP-TV-Z]{25}$'),
  node_id text NOT NULL CONSTRAINT step_inputs_node_ck CHECK (char_length(node_id) BETWEEN 1 AND 128),
  attempt integer NOT NULL CONSTRAINT step_inputs_attempt_ck CHECK (attempt >= 1),
  assignment_id text,
  form_id text NOT NULL,
  form_definition_hash text NOT NULL CONSTRAINT step_inputs_form_hash_ck CHECK (form_definition_hash ~ '^sha256:[0-9a-f]{64}$'),
  schema_version text NOT NULL DEFAULT '1' CONSTRAINT step_inputs_schema_version_ck CHECK (schema_version = '1'),
  payload jsonb NOT NULL CONSTRAINT step_inputs_payload_ck CHECK (
    jsonb_typeof(payload) = 'object' AND pg_column_size(payload) <= 65536),
  restricted_payload bytea CONSTRAINT step_inputs_restricted_ck CHECK (octet_length(restricted_payload) <= 65536),
  payload_hash text NOT NULL CONSTRAINT step_inputs_payload_hash_ck CHECK (payload_hash ~ '^sha256:[0-9a-f]{64}$'),
  outputs jsonb NOT NULL CONSTRAINT step_inputs_outputs_ck CHECK (jsonb_typeof(outputs) = 'object'),
  field_provenance jsonb NOT NULL CONSTRAINT step_inputs_provenance_ck CHECK (jsonb_typeof(field_provenance) = 'object'),
  agent_draft_id text CONSTRAINT step_inputs_draft_ck CHECK (agent_draft_id ~ '^agd_[0-7][0-9A-HJKMNP-TV-Z]{25}$'),
  attestations jsonb NOT NULL DEFAULT '[]' CONSTRAINT step_inputs_attestations_ck CHECK (jsonb_typeof(attestations) = 'array'),
  submitted_by_account_id text NOT NULL
    CONSTRAINT step_inputs_submitted_by_ck CHECK (submitted_by_account_id ~ '^[A-Za-z0-9][A-Za-z0-9:_-]{0,127}$'),
  principal_type text NOT NULL DEFAULT 'USER' CONSTRAINT step_inputs_principal_ck CHECK (principal_type = 'USER'),
  authz_policy_version_id text NOT NULL CONSTRAINT step_inputs_policy_ck CHECK (char_length(authz_policy_version_id) BETWEEN 1 AND 64),
  decision_id text CONSTRAINT step_inputs_decision_ck CHECK (decision_id ~ '^dec_[0-7][0-9A-HJKMNP-TV-Z]{25}$'),
  decision_revision integer NOT NULL CONSTRAINT step_inputs_decision_revision_ck CHECK (decision_revision >= 0),
  obligation_revision integer NOT NULL CONSTRAINT step_inputs_obligation_revision_ck CHECK (obligation_revision >= 0),
  data_origin text NOT NULL CONSTRAINT step_inputs_data_origin_ck
    CHECK (data_origin IN ('LIVE', 'SYNTHETIC', 'SANDBOX', 'RETROSPECTIVE')),
  namespace text CONSTRAINT step_inputs_namespace_ck CHECK (namespace ~ '^demo:[a-z0-9-]{1,40}$'),
  created_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT step_inputs_pkey PRIMARY KEY (id),
  CONSTRAINT step_inputs_step_key UNIQUE (tenant_id, step_id),
  CONSTRAINT step_inputs_form_fk FOREIGN KEY (tenant_id, form_id) REFERENCES public.forms (tenant_id, id),
  CONSTRAINT step_inputs_assignment_fk FOREIGN KEY (tenant_id, assignment_id)
    REFERENCES public.assignments (tenant_id, id)
);

-- ---------------------------------------------------------------------------------------------
-- approval_records (I) — design §3.4. R1 writes DECISION rows with decision_seq 0; WITHDRAWAL
-- rows and sequences above 0 arrive with R2.
CREATE TABLE IF NOT EXISTS public.approval_records (
  id text NOT NULL CONSTRAINT approval_records_id_ck CHECK (id ~ '^apr_[0-7][0-9A-HJKMNP-TV-Z]{25}$'),
  tenant_id text NOT NULL CONSTRAINT approval_records_tenant_fk REFERENCES public.tenants (id),
  run_id text NOT NULL CONSTRAINT approval_records_run_ck CHECK (run_id ~ '^run_[0-7][0-9A-HJKMNP-TV-Z]{25}$'),
  step_id text NOT NULL CONSTRAINT approval_records_step_ck CHECK (step_id ~ '^stp_[0-7][0-9A-HJKMNP-TV-Z]{25}$'),
  node_id text NOT NULL CONSTRAINT approval_records_node_ck CHECK (char_length(node_id) BETWEEN 1 AND 128),
  attempt integer NOT NULL CONSTRAINT approval_records_attempt_ck CHECK (attempt >= 1),
  record_kind text NOT NULL DEFAULT 'DECISION' CONSTRAINT approval_records_kind_ck CHECK (record_kind IN ('DECISION', 'WITHDRAWAL')),
  withdraws_approval_id text
    CONSTRAINT approval_records_withdraws_ck CHECK (withdraws_approval_id ~ '^apr_[0-7][0-9A-HJKMNP-TV-Z]{25}$'),
  decision_seq integer NOT NULL DEFAULT 0 CONSTRAINT approval_records_seq_ck CHECK (decision_seq >= 0),
  slot_key text NOT NULL DEFAULT 'main' CONSTRAINT approval_records_slot_ck CHECK (char_length(slot_key) BETWEEN 1 AND 64),
  stage_index integer NOT NULL DEFAULT 0 CONSTRAINT approval_records_stage_ck CHECK (stage_index >= 0),
  outcome text CONSTRAINT approval_records_outcome_ck CHECK (outcome IN ('APPROVE', 'REJECT', 'REQUEST_CHANGES')),
  comment text CONSTRAINT approval_records_comment_ck CHECK (char_length(comment) <= 4000),
  evidence_refs jsonb NOT NULL DEFAULT '[]' CONSTRAINT approval_records_evidence_ck CHECK (jsonb_typeof(evidence_refs) = 'array'),
  actor_account_id text NOT NULL
    CONSTRAINT approval_records_actor_ck CHECK (actor_account_id ~ '^[A-Za-z0-9][A-Za-z0-9:_-]{0,127}$'),
  principal_type text NOT NULL DEFAULT 'USER' CONSTRAINT approval_records_principal_ck CHECK (principal_type = 'USER'),
  assignment_id text,
  authz jsonb NOT NULL CONSTRAINT approval_records_authz_ck CHECK (jsonb_typeof(authz) = 'object'),
  sod jsonb NOT NULL CONSTRAINT approval_records_sod_ck CHECK (jsonb_typeof(sod) = 'object'),
  approval_policy_hash text NOT NULL CONSTRAINT approval_records_policy_hash_ck CHECK (approval_policy_hash ~ '^sha256:[0-9a-f]{64}$'),
  decision_id text NOT NULL CONSTRAINT approval_records_decision_ck CHECK (decision_id ~ '^dec_[0-7][0-9A-HJKMNP-TV-Z]{25}$'),
  decision_revision integer NOT NULL CONSTRAINT approval_records_decision_revision_ck CHECK (decision_revision >= 0),
  obligation_revision integer NOT NULL CONSTRAINT approval_records_obligation_revision_ck CHECK (obligation_revision >= 0),
  execution_revision bigint NOT NULL CONSTRAINT approval_records_execution_revision_ck CHECK (execution_revision >= 0),
  step_revision bigint NOT NULL CONSTRAINT approval_records_step_revision_ck CHECK (step_revision >= 0),
  checkpoint_id text NOT NULL CONSTRAINT approval_records_checkpoint_ck CHECK (checkpoint_id ~ '^chk_[0-7][0-9A-HJKMNP-TV-Z]{25}$'),
  clearance_id text NOT NULL CONSTRAINT approval_records_clearance_ck CHECK (char_length(clearance_id) BETWEEN 1 AND 64),
  obligation_keys text[] NOT NULL DEFAULT '{}',
  holds_checked_at timestamptz NOT NULL,
  aggregate_after jsonb NOT NULL CONSTRAINT approval_records_aggregate_ck CHECK (jsonb_typeof(aggregate_after) = 'object'),
  decided_at timestamptz NOT NULL,
  correlation_id text NOT NULL CONSTRAINT approval_records_correlation_ck CHECK (correlation_id ~ '^cor_[0-7][0-9A-HJKMNP-TV-Z]{25}$'),
  data_origin text NOT NULL CONSTRAINT approval_records_data_origin_ck
    CHECK (data_origin IN ('LIVE', 'SYNTHETIC', 'SANDBOX', 'RETROSPECTIVE')),
  namespace text CONSTRAINT approval_records_namespace_ck CHECK (namespace ~ '^demo:[a-z0-9-]{1,40}$'),
  created_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT approval_records_pkey PRIMARY KEY (id),
  CONSTRAINT approval_records_tenant_key UNIQUE (tenant_id, id),
  CONSTRAINT approval_records_decision_key UNIQUE (
    tenant_id, step_id, actor_account_id, decision_revision, record_kind, decision_seq),
  CONSTRAINT approval_records_assignment_fk FOREIGN KEY (tenant_id, assignment_id)
    REFERENCES public.assignments (tenant_id, id),
  CONSTRAINT approval_records_shape_ck CHECK (
    (record_kind = 'DECISION') = (outcome IS NOT NULL)
    AND (record_kind = 'WITHDRAWAL') = (withdraws_approval_id IS NOT NULL))
);

-- ---------------------------------------------------------------------------------------------
-- Indexes (design §3.2–3.4)
-- Activation idempotency: at most one open row per slot of a step.
CREATE UNIQUE INDEX IF NOT EXISTS assignments_open_slot_idx
  ON public.assignments (tenant_id, step_id, slot_key, stage_index)
  WHERE status IN ('POOL_OPEN', 'ASSIGNED', 'CLAIMED');
CREATE INDEX IF NOT EXISTS assignments_user_open_idx
  ON public.assignments (tenant_id, (coalesce(claimed_by_account_id, assignee_account_id)), due_at)
  WHERE status IN ('POOL_OPEN', 'ASSIGNED', 'CLAIMED');
CREATE INDEX IF NOT EXISTS assignments_pool_open_idx
  ON public.assignments (tenant_id, pool_mapping_key, due_at) WHERE status = 'POOL_OPEN';
CREATE INDEX IF NOT EXISTS assignments_overdue_idx
  ON public.assignments (tenant_id, due_at)
  WHERE status IN ('POOL_OPEN', 'ASSIGNED', 'CLAIMED') AND due_at IS NOT NULL;
CREATE INDEX IF NOT EXISTS assignments_step_idx ON public.assignments (tenant_id, step_id);
CREATE INDEX IF NOT EXISTS assignments_run_idx ON public.assignments (tenant_id, run_id);
CREATE INDEX IF NOT EXISTS forms_hash_idx ON public.forms (tenant_id, definition_hash);
CREATE INDEX IF NOT EXISTS step_inputs_run_idx ON public.step_inputs (tenant_id, run_id);
CREATE INDEX IF NOT EXISTS approval_records_step_idx
  ON public.approval_records (tenant_id, step_id, decided_at);
CREATE INDEX IF NOT EXISTS approval_records_run_idx ON public.approval_records (tenant_id, run_id);

-- ---------------------------------------------------------------------------------------------
-- Guard: an assignment's identity never changes and a terminal row stays closed (design §5.1).
CREATE OR REPLACE FUNCTION work.assignments_guard() RETURNS trigger
LANGUAGE plpgsql SECURITY INVOKER SET search_path = pg_catalog AS $$
BEGIN
  IF (NEW.id, NEW.tenant_id, NEW.run_id, NEW.step_id, NEW.node_id, NEW.attempt, NEW.kind,
      NEW.slot_key, NEW.stage_index, NEW.assignee_kind, NEW.assignee_account_id,
      NEW.pool_role_key, NEW.pool_mapping_key, NEW.source, NEW.supersedes_assignment_id,
      NEW.data_origin, NEW.namespace, NEW.sandbox, NEW.created_at)
     IS DISTINCT FROM
     (OLD.id, OLD.tenant_id, OLD.run_id, OLD.step_id, OLD.node_id, OLD.attempt, OLD.kind,
      OLD.slot_key, OLD.stage_index, OLD.assignee_kind, OLD.assignee_account_id,
      OLD.pool_role_key, OLD.pool_mapping_key, OLD.source, OLD.supersedes_assignment_id,
      OLD.data_origin, OLD.namespace, OLD.sandbox, OLD.created_at) THEN
    RAISE EXCEPTION USING ERRCODE = 'P0001', MESSAGE = 'POS_IMMUTABLE_COLUMN',
      DETAIL = 'assignments identity columns never change';
  END IF;
  IF OLD.status IN ('COMPLETED', 'REASSIGNED', 'CANCELLED')
     AND (to_jsonb(NEW) - ARRAY['updated_at', 'revision'])
         IS DISTINCT FROM (to_jsonb(OLD) - ARRAY['updated_at', 'revision']) THEN
    RAISE EXCEPTION USING ERRCODE = 'P0001', MESSAGE = 'POS_TERMINAL_ASSIGNMENT',
      DETAIL = format('%s is terminal', OLD.status);
  END IF;
  RETURN NEW;
END
$$;

SELECT kernel.ensure_trigger('public.assignments', 'assignments_guard',
  'BEFORE UPDATE ON $table FOR EACH ROW EXECUTE FUNCTION work.assignments_guard()');

-- ---------------------------------------------------------------------------------------------
-- RLS and grants: forms, step inputs and approval records insert-only; assignments mutable
-- without DELETE (D-04).
SELECT kernel.apply_tenant_rls('public.forms');
SELECT kernel.apply_tenant_rls('public.assignments');
SELECT kernel.apply_tenant_rls('public.step_inputs');
SELECT kernel.apply_tenant_rls('public.approval_records');

SELECT kernel.apply_mutable('public.assignments');
SELECT kernel.apply_insert_only('public.forms');
SELECT kernel.apply_insert_only('public.step_inputs');
SELECT kernel.apply_insert_only('public.approval_records');
