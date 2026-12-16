-- 0019_runtime_tables
-- Execution runtime state (S10 design §3; T10-016): runs, versioned variables, step executions,
-- decision evaluations, obligation instances, checkpoints and timers, with forced tenant RLS,
-- insert-only grants for decisions and checkpoints, and three guard triggers: pinned run columns
-- change only with a migration application (S10-DR-003, INV-03), terminal steps change only their
-- rework link, once (S10-DR-011), and obligations follow design §5.3 with immutable activation
-- columns (S10-DR-041/042). Child rows reference their run by (tenant_id, run_id), so no row can
-- point at another tenant's run. pos_app never deletes. One file instead of the plan's three
-- (tables, guards, indexes) because one migration number was allotted. Idempotent DDL only.

SET LOCAL lock_timeout = '5s';
SET LOCAL statement_timeout = '5min';

CREATE SCHEMA IF NOT EXISTS runtime;
GRANT USAGE ON SCHEMA runtime TO pos_app;

-- ---------------------------------------------------------------------------------------------
-- execution_runs (M) — design §3.1
CREATE TABLE IF NOT EXISTS public.execution_runs (
  id text NOT NULL
    CONSTRAINT execution_runs_id_ck CHECK (id ~ '^run_[0-7][0-9A-HJKMNP-TV-Z]{25}$'),
  tenant_id text NOT NULL CONSTRAINT execution_runs_tenant_fk REFERENCES public.tenants (id),
  procedure_id text NOT NULL
    CONSTRAINT execution_runs_procedure_ck CHECK (procedure_id ~ '^prc_[0-7][0-9A-HJKMNP-TV-Z]{25}$'),
  procedure_key text NOT NULL CONSTRAINT execution_runs_procedure_key_ck
    CHECK (procedure_key ~ '^[A-Za-z][A-Za-z0-9._-]*$' AND length(procedure_key) <= 128),
  procedure_version_id text NOT NULL CONSTRAINT execution_runs_version_ck
    CHECK (procedure_version_id ~ '^pv_[0-7][0-9A-HJKMNP-TV-Z]{25}$'),
  version_label text NOT NULL
    CONSTRAINT execution_runs_version_label_ck CHECK (length(version_label) BETWEEN 5 AND 64),
  artifact_hash text NOT NULL
    CONSTRAINT execution_runs_artifact_hash_ck CHECK (artifact_hash ~ '^sha256:[0-9a-f]{64}$'),
  context_contract_ref text
    CONSTRAINT execution_runs_contract_ref_ck CHECK (length(context_contract_ref) <= 200),
  rules_hash text CONSTRAINT execution_runs_rules_hash_ck CHECK (rules_hash ~ '^sha256:[0-9a-f]{64}$'),
  authority_mode text CONSTRAINT execution_runs_authority_ck
    CHECK (authority_mode IN ('INTERNAL_RECORD', 'EXTERNAL_SYSTEM')),
  qualification_scope_version_id text
    CONSTRAINT execution_runs_scope_version_ck CHECK (length(qualification_scope_version_id) <= 64),
  scope_hash text CONSTRAINT execution_runs_scope_hash_ck CHECK (scope_hash ~ '^sha256:[0-9a-f]{64}$'),
  migration_application_id text
    CONSTRAINT execution_runs_migration_ck CHECK (length(migration_application_id) <= 64),
  state text NOT NULL DEFAULT 'READY' CONSTRAINT execution_runs_state_ck CHECK (state IN (
    'DRAFT', 'READY', 'RUNNING', 'WAITING', 'BLOCKED', 'PAUSED', 'COMPLETED',
    'COMPLETED_WITH_EXCEPTION', 'FAILED', 'CANCELLED', 'TERMINATED')),
  block_reasons jsonb NOT NULL DEFAULT '[]'
    CONSTRAINT execution_runs_block_reasons_ck CHECK (jsonb_typeof(block_reasons) = 'array'),
  pause jsonb CONSTRAINT execution_runs_pause_ck CHECK (jsonb_typeof(pause) = 'object'),
  terminal jsonb CONSTRAINT execution_runs_terminal_ck CHECK (jsonb_typeof(terminal) = 'object'),
  context_revision bigint NOT NULL DEFAULT 0
    CONSTRAINT execution_runs_context_revision_ck CHECK (context_revision >= 0),
  decision_revision bigint NOT NULL DEFAULT 0
    CONSTRAINT execution_runs_decision_revision_ck CHECK (decision_revision >= 0),
  obligation_revision bigint NOT NULL DEFAULT 0
    CONSTRAINT execution_runs_obligation_revision_ck CHECK (obligation_revision >= 0),
  current_decision_id text CONSTRAINT execution_runs_current_decision_ck
    CHECK (current_decision_id ~ '^dec_[0-7][0-9A-HJKMNP-TV-Z]{25}$'),
  current_snapshot_id text CONSTRAINT execution_runs_current_snapshot_ck
    CHECK (current_snapshot_id ~ '^css_[0-7][0-9A-HJKMNP-TV-Z]{25}$'),
  taken_routes jsonb NOT NULL DEFAULT '{}'
    CONSTRAINT execution_runs_taken_routes_ck CHECK (jsonb_typeof(taken_routes) = 'object'),
  loop_state jsonb NOT NULL DEFAULT '{}'
    CONSTRAINT execution_runs_loop_state_ck CHECK (jsonb_typeof(loop_state) = 'object'),
  final_decision_ack jsonb
    CONSTRAINT execution_runs_final_ack_ck CHECK (jsonb_typeof(final_decision_ack) = 'object'),
  needs_advance boolean NOT NULL DEFAULT false,
  advance_requested_at timestamptz,
  initiated_by jsonb NOT NULL CONSTRAINT execution_runs_initiated_by_ck CHECK (
    jsonb_typeof(initiated_by) = 'object' AND initiated_by ? 'type'),
  requester_account_id text
    CONSTRAINT execution_runs_requester_ck CHECK (length(requester_account_id) BETWEEN 1 AND 128),
  initiating_surface text NOT NULL
    CONSTRAINT execution_runs_surface_ck CHECK (length(initiating_surface) BETWEEN 1 AND 64),
  linked_issue_ref jsonb
    CONSTRAINT execution_runs_issue_ref_ck CHECK (jsonb_typeof(linked_issue_ref) = 'object'),
  inputs_hash text NOT NULL
    CONSTRAINT execution_runs_inputs_hash_ck CHECK (inputs_hash ~ '^sha256:[0-9a-f]{64}$'),
  -- R2 subprocedures; the references are added with that feature.
  parent_run_id text CONSTRAINT execution_runs_parent_run_ck
    CHECK (parent_run_id ~ '^run_[0-7][0-9A-HJKMNP-TV-Z]{25}$'),
  parent_step_id text CONSTRAINT execution_runs_parent_step_ck
    CHECK (parent_step_id ~ '^stp_[0-7][0-9A-HJKMNP-TV-Z]{25}$'),
  root_run_id text CONSTRAINT execution_runs_root_run_ck
    CHECK (root_run_id ~ '^run_[0-7][0-9A-HJKMNP-TV-Z]{25}$'),
  depth smallint NOT NULL DEFAULT 0 CONSTRAINT execution_runs_depth_ck CHECK (depth BETWEEN 0 AND 5),
  data_origin text NOT NULL
    CONSTRAINT execution_runs_data_origin_ck CHECK (data_origin IN ('LIVE', 'SYNTHETIC')),
  namespace text
    CONSTRAINT execution_runs_namespace_ck CHECK (namespace ~ '^demo:[a-z0-9-]{1,40}$'),
  correlation_id text NOT NULL CONSTRAINT execution_runs_correlation_ck
    CHECK (correlation_id ~ '^cor_[0-7][0-9A-HJKMNP-TV-Z]{25}$'),
  started_at timestamptz,
  completed_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  revision bigint NOT NULL DEFAULT 1 CONSTRAINT execution_runs_revision_ck CHECK (revision >= 1),
  CONSTRAINT execution_runs_pkey PRIMARY KEY (id),
  CONSTRAINT execution_runs_tenant_id_key UNIQUE (tenant_id, id),
  -- A terminal run records how it ended; a paused run why (S10-DR-091).
  CONSTRAINT execution_runs_terminal_state_ck CHECK (
    (state IN ('COMPLETED', 'COMPLETED_WITH_EXCEPTION', 'FAILED', 'CANCELLED', 'TERMINATED'))
      = (terminal IS NOT NULL)),
  CONSTRAINT execution_runs_pause_state_ck CHECK ((state = 'PAUSED') = (pause IS NOT NULL))
);

-- ---------------------------------------------------------------------------------------------
-- execution_variables (M, versioned rows) — design §3.2
CREATE TABLE IF NOT EXISTS public.execution_variables (
  tenant_id text NOT NULL CONSTRAINT execution_variables_tenant_fk REFERENCES public.tenants (id),
  run_id text NOT NULL,
  key text NOT NULL
    CONSTRAINT execution_variables_key_ck CHECK (key ~ '^[a-z][a-zA-Z0-9_]{0,63}$'),
  version integer NOT NULL CONSTRAINT execution_variables_version_ck CHECK (version >= 1),
  is_current boolean NOT NULL DEFAULT true,
  value jsonb,
  value_hash text NOT NULL
    CONSTRAINT execution_variables_value_hash_ck CHECK (value_hash ~ '^sha256:[0-9a-f]{64}$'),
  sensitivity text NOT NULL CONSTRAINT execution_variables_sensitivity_ck
    CHECK (sensitivity IN ('PUBLIC', 'INTERNAL', 'CONFIDENTIAL', 'RESTRICTED')),
  source text NOT NULL CONSTRAINT execution_variables_source_ck
    CHECK (source IN ('INPUT', 'NODE_OUTPUT', 'DECISION_OUTPUT', 'SYSTEM', 'MIGRATION')),
  written_by_step_id text CONSTRAINT execution_variables_step_ck
    CHECK (written_by_step_id ~ '^stp_[0-7][0-9A-HJKMNP-TV-Z]{25}$'),
  decision_id text
    CONSTRAINT execution_variables_decision_ck CHECK (decision_id ~ '^dec_[0-7][0-9A-HJKMNP-TV-Z]{25}$'),
  created_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT execution_variables_pkey PRIMARY KEY (tenant_id, run_id, key, version),
  CONSTRAINT execution_variables_run_fk FOREIGN KEY (tenant_id, run_id)
    REFERENCES public.execution_runs (tenant_id, id)
);
CREATE UNIQUE INDEX IF NOT EXISTS execution_variables_current_key
  ON public.execution_variables (tenant_id, run_id, key) WHERE is_current;

-- ---------------------------------------------------------------------------------------------
-- step_executions (M) — design §3.3
CREATE TABLE IF NOT EXISTS public.step_executions (
  id text NOT NULL
    CONSTRAINT step_executions_id_ck CHECK (id ~ '^stp_[0-7][0-9A-HJKMNP-TV-Z]{25}$'),
  tenant_id text NOT NULL CONSTRAINT step_executions_tenant_fk REFERENCES public.tenants (id),
  run_id text NOT NULL,
  node_id text NOT NULL CONSTRAINT step_executions_node_ck
    CHECK (node_id ~ '^[A-Za-z][A-Za-z0-9_.-]*$' AND length(node_id) <= 128),
  node_type text NOT NULL CONSTRAINT step_executions_node_type_ck CHECK (node_type IN (
    'start', 'end', 'human_task', 'approval', 'decision', 'service_action', 'evidence_collection',
    'wait', 'parallel_split', 'parallel_join', 'subprocedure', 'compensation', 'validation')),
  token_key text NOT NULL DEFAULT 'main'
    CONSTRAINT step_executions_token_ck CHECK (length(token_key) BETWEEN 1 AND 256),
  attempt integer NOT NULL DEFAULT 1 CONSTRAINT step_executions_attempt_ck CHECK (attempt >= 1),
  iteration integer NOT NULL DEFAULT 0
    CONSTRAINT step_executions_iteration_ck CHECK (iteration >= 0),
  loop_key text CONSTRAINT step_executions_loop_key_ck CHECK (length(loop_key) <= 128),
  state text NOT NULL DEFAULT 'LOCKED' CONSTRAINT step_executions_state_ck CHECK (state IN (
    'LOCKED', 'READY', 'ASSIGNED', 'IN_PROGRESS', 'WAITING_APPROVAL', 'WAITING_EXTERNAL',
    'BLOCKED', 'COMPLETED', 'SKIPPED', 'WAIVED', 'FAILED', 'CANCELLED')),
  outcome text CONSTRAINT step_executions_outcome_ck CHECK (length(outcome) BETWEEN 1 AND 64),
  block_reasons jsonb NOT NULL DEFAULT '[]'
    CONSTRAINT step_executions_block_reasons_ck CHECK (jsonb_typeof(block_reasons) = 'array'),
  activation_kind text NOT NULL DEFAULT 'GRAPH'
    CONSTRAINT step_executions_activation_ck CHECK (activation_kind IN (
      'GRAPH', 'OBLIGATION_REOPEN', 'OBLIGATION_ACTIVATION', 'MIGRATION', 'RETRY', 'LOOP')),
  activated_by_decision_id text CONSTRAINT step_executions_activated_by_ck
    CHECK (activated_by_decision_id ~ '^dec_[0-7][0-9A-HJKMNP-TV-Z]{25}$'),
  assignment_ref text CONSTRAINT step_executions_assignment_ck CHECK (length(assignment_ref) <= 64),
  step_input_id text CONSTRAINT step_executions_input_ck CHECK (length(step_input_id) <= 64),
  action_intent_ref text
    CONSTRAINT step_executions_intent_ck CHECK (action_intent_ref ~ '^ijb_[0-7][0-9A-HJKMNP-TV-Z]{25}$'),
  child_run_id text
    CONSTRAINT step_executions_child_ck CHECK (child_run_id ~ '^run_[0-7][0-9A-HJKMNP-TV-Z]{25}$'),
  due_at timestamptz,
  ready_at timestamptz,
  started_at timestamptz,
  completed_at timestamptz,
  completed_by jsonb
    CONSTRAINT step_executions_completed_by_ck CHECK (jsonb_typeof(completed_by) = 'object'),
  completion_basis jsonb
    CONSTRAINT step_executions_basis_ck CHECK (jsonb_typeof(completion_basis) = 'object'),
  retry jsonb NOT NULL DEFAULT '{"count":0}'
    CONSTRAINT step_executions_retry_ck CHECK (jsonb_typeof(retry) = 'object'),
  skip_reason jsonb
    CONSTRAINT step_executions_skip_reason_ck CHECK (jsonb_typeof(skip_reason) = 'object'),
  waiver_id text
    CONSTRAINT step_executions_waiver_ck CHECK (waiver_id ~ '^wvr_[0-7][0-9A-HJKMNP-TV-Z]{25}$'),
  superseded_by_step_id text CONSTRAINT step_executions_superseded_ck
    CHECK (superseded_by_step_id ~ '^stp_[0-7][0-9A-HJKMNP-TV-Z]{25}$'),
  exception_path boolean NOT NULL DEFAULT false,
  data_origin text NOT NULL
    CONSTRAINT step_executions_data_origin_ck CHECK (data_origin IN ('LIVE', 'SYNTHETIC')),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  revision bigint NOT NULL DEFAULT 1 CONSTRAINT step_executions_revision_ck CHECK (revision >= 1),
  CONSTRAINT step_executions_pkey PRIMARY KEY (id),
  CONSTRAINT step_executions_tenant_id_key UNIQUE (tenant_id, id),
  CONSTRAINT step_executions_run_fk FOREIGN KEY (tenant_id, run_id)
    REFERENCES public.execution_runs (tenant_id, id),
  CONSTRAINT step_executions_token_key UNIQUE (tenant_id, run_id, node_id, token_key, iteration, attempt),
  -- Only dead-path elimination skips a step, and it says why (S10-DR-013).
  CONSTRAINT step_executions_skipped_ck CHECK ((state = 'SKIPPED') = (skip_reason IS NOT NULL))
);

-- ---------------------------------------------------------------------------------------------
-- decision_evaluations (I) — design §3.4
CREATE TABLE IF NOT EXISTS public.decision_evaluations (
  id text NOT NULL
    CONSTRAINT decision_evaluations_id_ck CHECK (id ~ '^dec_[0-7][0-9A-HJKMNP-TV-Z]{25}$'),
  tenant_id text NOT NULL CONSTRAINT decision_evaluations_tenant_fk REFERENCES public.tenants (id),
  run_id text NOT NULL,
  evaluation_kind text NOT NULL CONSTRAINT decision_evaluations_kind_ck CHECK (evaluation_kind IN (
    'CONTEXT_RULES', 'NODE_CONDITION', 'OVERRIDE_REEVALUATION', 'MIGRATION_REEVALUATION')),
  checkpoint_id text
    CONSTRAINT decision_evaluations_checkpoint_ck CHECK (checkpoint_id ~ '^chk_[0-7][0-9A-HJKMNP-TV-Z]{25}$'),
  checkpoint_attempt_key text NOT NULL CONSTRAINT decision_evaluations_attempt_key_ck
    CHECK (length(checkpoint_attempt_key) BETWEEN 1 AND 200),
  node_id text CONSTRAINT decision_evaluations_node_ck CHECK (length(node_id) <= 128),
  execution_revision bigint NOT NULL
    CONSTRAINT decision_evaluations_execution_revision_ck CHECK (execution_revision >= 1),
  decision_revision bigint NOT NULL
    CONSTRAINT decision_evaluations_decision_revision_ck CHECK (decision_revision >= 0),
  obligation_revision bigint NOT NULL
    CONSTRAINT decision_evaluations_obligation_revision_ck CHECK (obligation_revision >= 0),
  supersedes_decision_id text CONSTRAINT decision_evaluations_supersedes_ck
    CHECK (supersedes_decision_id ~ '^dec_[0-7][0-9A-HJKMNP-TV-Z]{25}$'),
  procedure_version_id text NOT NULL CONSTRAINT decision_evaluations_version_ck
    CHECK (procedure_version_id ~ '^pv_[0-7][0-9A-HJKMNP-TV-Z]{25}$'),
  artifact_hash text NOT NULL
    CONSTRAINT decision_evaluations_artifact_hash_ck CHECK (artifact_hash ~ '^sha256:[0-9a-f]{64}$'),
  rules_hash text NOT NULL
    CONSTRAINT decision_evaluations_rules_hash_ck CHECK (rules_hash ~ '^sha256:[0-9a-f]{64}$'),
  rule_set_provenance jsonb NOT NULL
    CONSTRAINT decision_evaluations_provenance_ck CHECK (jsonb_typeof(rule_set_provenance) = 'object'),
  context_contract_ref text
    CONSTRAINT decision_evaluations_contract_ck CHECK (length(context_contract_ref) <= 200),
  snapshot_id text
    CONSTRAINT decision_evaluations_snapshot_ck CHECK (snapshot_id ~ '^css_[0-7][0-9A-HJKMNP-TV-Z]{25}$'),
  snapshot_hash text
    CONSTRAINT decision_evaluations_snapshot_hash_ck CHECK (snapshot_hash ~ '^sha256:[0-9a-f]{64}$'),
  inputs jsonb NOT NULL CONSTRAINT decision_evaluations_inputs_ck CHECK (jsonb_typeof(inputs) = 'array'),
  material_inputs_hash text NOT NULL CONSTRAINT decision_evaluations_material_hash_ck
    CHECK (material_inputs_hash ~ '^sha256:[0-9a-f]{64}$'),
  evaluation_time timestamptz NOT NULL,
  principal jsonb NOT NULL
    CONSTRAINT decision_evaluations_principal_ck CHECK (jsonb_typeof(principal) = 'object'),
  rule_results jsonb NOT NULL
    CONSTRAINT decision_evaluations_rule_results_ck CHECK (jsonb_typeof(rule_results) = 'array'),
  matched_rule_ids text[] NOT NULL,
  route text NOT NULL CONSTRAINT decision_evaluations_route_ck CHECK (length(route) BETWEEN 1 AND 64),
  reason_codes text[] NOT NULL,
  permitted_dispositions text[] NOT NULL,
  activated_obligations jsonb NOT NULL CONSTRAINT decision_evaluations_activated_ck
    CHECK (jsonb_typeof(activated_obligations) = 'array'),
  overrides jsonb NOT NULL DEFAULT '[]'
    CONSTRAINT decision_evaluations_overrides_ck CHECK (jsonb_typeof(overrides) = 'array'),
  runtime_core_version text NOT NULL
    CONSTRAINT decision_evaluations_core_version_ck CHECK (length(runtime_core_version) <= 64),
  evaluation_hash text NOT NULL
    CONSTRAINT decision_evaluations_evaluation_hash_ck CHECK (evaluation_hash ~ '^sha256:[0-9a-f]{64}$'),
  data_origin text NOT NULL
    CONSTRAINT decision_evaluations_data_origin_ck CHECK (data_origin IN ('LIVE', 'SYNTHETIC')),
  created_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT decision_evaluations_pkey PRIMARY KEY (id),
  CONSTRAINT decision_evaluations_run_fk FOREIGN KEY (tenant_id, run_id)
    REFERENCES public.execution_runs (tenant_id, id),
  CONSTRAINT decision_evaluations_attempt_key UNIQUE (tenant_id, run_id, checkpoint_attempt_key)
);
CREATE UNIQUE INDEX IF NOT EXISTS decision_evaluations_revision_key
  ON public.decision_evaluations (tenant_id, run_id, decision_revision)
  WHERE evaluation_kind <> 'NODE_CONDITION';

-- ---------------------------------------------------------------------------------------------
-- execution_obligations (M; transitions guarded) — design §3.5
CREATE TABLE IF NOT EXISTS public.execution_obligations (
  id text NOT NULL
    CONSTRAINT execution_obligations_id_ck CHECK (id ~ '^obl_[0-7][0-9A-HJKMNP-TV-Z]{25}$'),
  tenant_id text NOT NULL CONSTRAINT execution_obligations_tenant_fk REFERENCES public.tenants (id),
  run_id text NOT NULL,
  obligation_key text NOT NULL CONSTRAINT execution_obligations_key_ck
    CHECK (obligation_key ~ '^[A-Za-z][A-Za-z0-9_.:-]*$' AND length(obligation_key) <= 128),
  instance_seq integer NOT NULL CONSTRAINT execution_obligations_seq_ck CHECK (instance_seq >= 1),
  lifecycle text NOT NULL CONSTRAINT execution_obligations_lifecycle_ck
    CHECK (lifecycle IN ('EXECUTION_GATE', 'QUALIFICATION_CONDITION')),
  applicability text NOT NULL CONSTRAINT execution_obligations_applicability_ck
    CHECK (applicability IN ('ALWAYS', 'ALWAYS_BEFORE_QUALIFICATION', 'ACTIVATED_BY_RULE')),
  status text NOT NULL DEFAULT 'ACTIVE' CONSTRAINT execution_obligations_status_ck CHECK (status IN (
    'ACTIVE', 'SATISFIED', 'REQUIRES_REVIEW', 'WAIVED', 'RETIRED', 'BREACHED', 'TRANSFERRED')),
  activation_state text NOT NULL DEFAULT 'ACTIVATED_BY_CURRENT_DECISION'
    CONSTRAINT execution_obligations_activation_ck CHECK (activation_state IN (
      'ACTIVATED_BY_CURRENT_DECISION', 'NOT_ACTIVATED_BY_CURRENT_DECISION')),
  activated_by_decision_id text NOT NULL CONSTRAINT execution_obligations_activated_by_ck
    CHECK (activated_by_decision_id ~ '^dec_[0-7][0-9A-HJKMNP-TV-Z]{25}$'),
  activated_at timestamptz NOT NULL,
  activated_obligation_revision bigint NOT NULL
    CONSTRAINT execution_obligations_activated_revision_ck CHECK (activated_obligation_revision >= 0),
  activating_rule_id text
    CONSTRAINT execution_obligations_rule_ck CHECK (length(activating_rule_id) <= 128),
  activating_facts jsonb NOT NULL
    CONSTRAINT execution_obligations_facts_ck CHECK (jsonb_typeof(activating_facts) = 'object'),
  governing_source jsonb NOT NULL
    CONSTRAINT execution_obligations_source_ck CHECK (jsonb_typeof(governing_source) = 'object'),
  evidence_contract_ref text
    CONSTRAINT execution_obligations_evidence_ck CHECK (length(evidence_contract_ref) <= 200),
  approval_role_key text
    CONSTRAINT execution_obligations_role_ck CHECK (length(approval_role_key) <= 128),
  node_id text CONSTRAINT execution_obligations_node_ck CHECK (length(node_id) <= 128),
  waivable boolean NOT NULL,
  reuse_policy text NOT NULL CONSTRAINT execution_obligations_reuse_ck
    CHECK (reuse_policy IN ('SAME_SUPPORTING_FACTS', 'NEVER')),
  current_decision_id text NOT NULL CONSTRAINT execution_obligations_current_decision_ck
    CHECK (current_decision_id ~ '^dec_[0-7][0-9A-HJKMNP-TV-Z]{25}$'),
  satisfied jsonb
    CONSTRAINT execution_obligations_satisfied_ck CHECK (jsonb_typeof(satisfied) = 'object'),
  review_required jsonb
    CONSTRAINT execution_obligations_review_ck CHECK (jsonb_typeof(review_required) = 'object'),
  retirement jsonb
    CONSTRAINT execution_obligations_retirement_ck CHECK (jsonb_typeof(retirement) = 'object'),
  waiver_id text
    CONSTRAINT execution_obligations_waiver_ck CHECK (waiver_id ~ '^wvr_[0-7][0-9A-HJKMNP-TV-Z]{25}$'),
  transfer jsonb CONSTRAINT execution_obligations_transfer_ck CHECK (jsonb_typeof(transfer) = 'object'),
  condition_handoff jsonb
    CONSTRAINT execution_obligations_handoff_ck CHECK (jsonb_typeof(condition_handoff) = 'object'),
  tracked_on_qualification boolean NOT NULL DEFAULT false,
  status_changed_at timestamptz NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  revision bigint NOT NULL DEFAULT 1
    CONSTRAINT execution_obligations_revision_ck CHECK (revision >= 1),
  CONSTRAINT execution_obligations_pkey PRIMARY KEY (id),
  CONSTRAINT execution_obligations_run_fk FOREIGN KEY (tenant_id, run_id)
    REFERENCES public.execution_runs (tenant_id, id),
  CONSTRAINT execution_obligations_instance_key UNIQUE (tenant_id, run_id, obligation_key, instance_seq),
  -- A breach is a qualification-condition outcome only (S10-DR-042).
  CONSTRAINT execution_obligations_breach_ck
    CHECK (status <> 'BREACHED' OR lifecycle = 'QUALIFICATION_CONDITION')
);

-- ---------------------------------------------------------------------------------------------
-- execution_checkpoints (I) — design §3.6
CREATE TABLE IF NOT EXISTS public.execution_checkpoints (
  id text NOT NULL
    CONSTRAINT execution_checkpoints_id_ck CHECK (id ~ '^chk_[0-7][0-9A-HJKMNP-TV-Z]{25}$'),
  tenant_id text NOT NULL CONSTRAINT execution_checkpoints_tenant_fk REFERENCES public.tenants (id),
  run_id text NOT NULL,
  -- RuntimeCheckpointKind (S10 §19.3 mapping onto the S05 CheckpointKind).
  kind text NOT NULL CONSTRAINT execution_checkpoints_kind_ck CHECK (kind IN (
    'RUN_START', 'CONTROLLED_APPROVAL', 'QUALIFICATION_DECISION', 'EXTERNAL_APPLICATION',
    'MANUAL_REFRESH', 'BACKGROUND_REFRESH', 'MIGRATION')),
  step_id text
    CONSTRAINT execution_checkpoints_step_ck CHECK (step_id ~ '^stp_[0-7][0-9A-HJKMNP-TV-Z]{25}$'),
  controlled_action text CONSTRAINT execution_checkpoints_action_ck CHECK (controlled_action IN (
    'STEP_COMPLETION', 'APPROVAL_DECISION', 'QUALIFICATION_DECISION', 'EXTERNAL_APPLICATION',
    'EXECUTION_START', 'ALL_CONTROLLED')),
  causation_id text NOT NULL
    CONSTRAINT execution_checkpoints_causation_ck CHECK (length(causation_id) BETWEEN 1 AND 128),
  snapshot_id text
    CONSTRAINT execution_checkpoints_snapshot_ck CHECK (snapshot_id ~ '^css_[0-7][0-9A-HJKMNP-TV-Z]{25}$'),
  snapshot_hash text
    CONSTRAINT execution_checkpoints_snapshot_hash_ck CHECK (snapshot_hash ~ '^sha256:[0-9a-f]{64}$'),
  contract_ref text CONSTRAINT execution_checkpoints_contract_ck CHECK (length(contract_ref) <= 200),
  sources jsonb NOT NULL
    CONSTRAINT execution_checkpoints_sources_ck CHECK (jsonb_typeof(sources) = 'array'),
  checked_at timestamptz NOT NULL,
  freshness_tolerance_seconds integer
    CONSTRAINT execution_checkpoints_tolerance_ck CHECK (freshness_tolerance_seconds >= 0),
  oldest_source_checked_at timestamptz,
  freshness_ok boolean NOT NULL,
  coverage_ok boolean NOT NULL,
  block_codes text[] NOT NULL,
  outcome text NOT NULL CONSTRAINT execution_checkpoints_outcome_ck CHECK (outcome IN (
    'REAFFIRMED', 'NEW_DECISION', 'RESOLUTION_FAILED', 'NOT_APPLICABLE')),
  prior_decision_id text
    CONSTRAINT execution_checkpoints_prior_ck CHECK (prior_decision_id ~ '^dec_[0-7][0-9A-HJKMNP-TV-Z]{25}$'),
  resulting_decision_id text CONSTRAINT execution_checkpoints_resulting_ck
    CHECK (resulting_decision_id ~ '^dec_[0-7][0-9A-HJKMNP-TV-Z]{25}$'),
  resulting_decision_revision bigint,
  resulting_obligation_revision bigint,
  holds_evaluated jsonb NOT NULL
    CONSTRAINT execution_checkpoints_holds_ck CHECK (jsonb_typeof(holds_evaluated) = 'array'),
  principal jsonb NOT NULL
    CONSTRAINT execution_checkpoints_principal_ck CHECK (jsonb_typeof(principal) = 'object'),
  consistency jsonb NOT NULL CONSTRAINT execution_checkpoints_consistency_ck CHECK (
    jsonb_typeof(consistency) = 'object' AND consistency ->> 'externalLock' = 'NONE'),
  data_origin text NOT NULL
    CONSTRAINT execution_checkpoints_data_origin_ck CHECK (data_origin IN ('LIVE', 'SYNTHETIC')),
  created_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT execution_checkpoints_pkey PRIMARY KEY (id),
  CONSTRAINT execution_checkpoints_run_fk FOREIGN KEY (tenant_id, run_id)
    REFERENCES public.execution_runs (tenant_id, id),
  -- A failed resolution has no snapshot (design §3.6).
  CONSTRAINT execution_checkpoints_snapshot_outcome_ck
    CHECK (outcome <> 'RESOLUTION_FAILED' OR snapshot_id IS NULL)
);

-- ---------------------------------------------------------------------------------------------
-- runtime_timers (M) — design §3.7; R1 uses RETRY_BACKOFF and RECONCILE.
CREATE TABLE IF NOT EXISTS public.runtime_timers (
  id text NOT NULL
    CONSTRAINT runtime_timers_id_ck CHECK (id ~ '^tmr_[0-7][0-9A-HJKMNP-TV-Z]{25}$'),
  tenant_id text NOT NULL CONSTRAINT runtime_timers_tenant_fk REFERENCES public.tenants (id),
  run_id text NOT NULL,
  step_id text
    CONSTRAINT runtime_timers_step_ck CHECK (step_id ~ '^stp_[0-7][0-9A-HJKMNP-TV-Z]{25}$'),
  kind text NOT NULL CONSTRAINT runtime_timers_kind_ck CHECK (kind IN (
    'RETRY_BACKOFF', 'RECONCILE', 'WAIT', 'NODE_TIMEOUT', 'ESCALATION', 'SLO_CHECK')),
  fire_at timestamptz NOT NULL,
  status text NOT NULL DEFAULT 'SCHEDULED' CONSTRAINT runtime_timers_status_ck
    CHECK (status IN ('SCHEDULED', 'FIRED', 'CANCELLED', 'SUPERSEDED', 'DEFERRED')),
  job_key text NOT NULL,
  payload jsonb NOT NULL DEFAULT '{}'
    CONSTRAINT runtime_timers_payload_ck CHECK (jsonb_typeof(payload) = 'object'),
  fired_at timestamptz,
  cancelled_reason text
    CONSTRAINT runtime_timers_cancelled_reason_ck CHECK (length(cancelled_reason) <= 64),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  revision bigint NOT NULL DEFAULT 1 CONSTRAINT runtime_timers_revision_ck CHECK (revision >= 1),
  CONSTRAINT runtime_timers_pkey PRIMARY KEY (id),
  CONSTRAINT runtime_timers_run_fk FOREIGN KEY (tenant_id, run_id)
    REFERENCES public.execution_runs (tenant_id, id),
  CONSTRAINT runtime_timers_job_key UNIQUE (job_key),
  CONSTRAINT runtime_timers_job_key_ck CHECK (job_key = 'rt:tmr:' || id)
);

-- ---------------------------------------------------------------------------------------------
-- Indexes (design §3.1–3.7)
CREATE INDEX IF NOT EXISTS execution_runs_state_idx
  ON public.execution_runs (tenant_id, state, updated_at DESC);
CREATE INDEX IF NOT EXISTS execution_runs_procedure_idx
  ON public.execution_runs (tenant_id, procedure_id, state);
CREATE INDEX IF NOT EXISTS execution_runs_version_idx
  ON public.execution_runs (tenant_id, procedure_version_id);
CREATE INDEX IF NOT EXISTS execution_runs_scope_idx
  ON public.execution_runs (tenant_id, qualification_scope_version_id);
CREATE INDEX IF NOT EXISTS execution_runs_needs_advance_idx
  ON public.execution_runs (tenant_id) WHERE needs_advance;
CREATE INDEX IF NOT EXISTS execution_runs_correlation_idx
  ON public.execution_runs (tenant_id, correlation_id);
CREATE INDEX IF NOT EXISTS execution_runs_parent_idx
  ON public.execution_runs (tenant_id, parent_run_id);
CREATE INDEX IF NOT EXISTS step_executions_run_state_idx
  ON public.step_executions (tenant_id, run_id, state);
CREATE INDEX IF NOT EXISTS step_executions_due_idx
  ON public.step_executions (tenant_id, state, due_at)
  WHERE state NOT IN ('COMPLETED', 'SKIPPED', 'WAIVED', 'FAILED', 'CANCELLED');
CREATE INDEX IF NOT EXISTS step_executions_intent_idx
  ON public.step_executions (tenant_id, action_intent_ref);
CREATE INDEX IF NOT EXISTS decision_evaluations_run_idx
  ON public.decision_evaluations (tenant_id, run_id, created_at);
CREATE INDEX IF NOT EXISTS decision_evaluations_snapshot_idx
  ON public.decision_evaluations (tenant_id, snapshot_id);
CREATE INDEX IF NOT EXISTS execution_obligations_run_status_idx
  ON public.execution_obligations (tenant_id, run_id, status);
CREATE INDEX IF NOT EXISTS execution_obligations_open_idx
  ON public.execution_obligations (tenant_id, status, lifecycle)
  WHERE status IN ('ACTIVE', 'REQUIRES_REVIEW');
CREATE INDEX IF NOT EXISTS execution_checkpoints_run_idx
  ON public.execution_checkpoints (tenant_id, run_id, kind, checked_at DESC);
CREATE INDEX IF NOT EXISTS runtime_timers_due_idx
  ON public.runtime_timers (tenant_id, status, fire_at) WHERE status = 'SCHEDULED';

-- ---------------------------------------------------------------------------------------------
-- Guards

-- S10-DR-003 (INV-03): pinned columns change only together with migration_application_id;
-- identity columns never change.
CREATE OR REPLACE FUNCTION runtime.execution_runs_pin_guard() RETURNS trigger
LANGUAGE plpgsql SECURITY INVOKER SET search_path = pg_catalog AS $$
BEGIN
  IF (NEW.id, NEW.tenant_id, NEW.procedure_id, NEW.procedure_key, NEW.initiated_by,
      NEW.requester_account_id, NEW.initiating_surface, NEW.inputs_hash, NEW.parent_run_id,
      NEW.parent_step_id, NEW.root_run_id, NEW.depth, NEW.data_origin, NEW.namespace,
      NEW.correlation_id, NEW.created_at)
     IS DISTINCT FROM
     (OLD.id, OLD.tenant_id, OLD.procedure_id, OLD.procedure_key, OLD.initiated_by,
      OLD.requester_account_id, OLD.initiating_surface, OLD.inputs_hash, OLD.parent_run_id,
      OLD.parent_step_id, OLD.root_run_id, OLD.depth, OLD.data_origin, OLD.namespace,
      OLD.correlation_id, OLD.created_at) THEN
    RAISE EXCEPTION USING ERRCODE = 'P0001', MESSAGE = 'POS_IMMUTABLE_COLUMN',
      DETAIL = 'execution_runs identity columns never change';
  END IF;
  IF (NEW.procedure_version_id, NEW.version_label, NEW.artifact_hash, NEW.context_contract_ref,
      NEW.rules_hash, NEW.authority_mode, NEW.qualification_scope_version_id, NEW.scope_hash)
     IS DISTINCT FROM
     (OLD.procedure_version_id, OLD.version_label, OLD.artifact_hash, OLD.context_contract_ref,
      OLD.rules_hash, OLD.authority_mode, OLD.qualification_scope_version_id, OLD.scope_hash)
     AND (NEW.migration_application_id IS NULL
          OR NEW.migration_application_id IS NOT DISTINCT FROM OLD.migration_application_id) THEN
    RAISE EXCEPTION USING ERRCODE = 'P0001', MESSAGE = 'POS_PINNED_COLUMN',
      DETAIL = 'pinned execution_runs columns change only with a new migration_application_id';
  END IF;
  RETURN NEW;
END
$$;

-- S10-DR-011: a terminal step is history; only its rework link may be set, once.
CREATE OR REPLACE FUNCTION runtime.step_executions_terminal_guard() RETURNS trigger
LANGUAGE plpgsql SECURITY INVOKER SET search_path = pg_catalog AS $$
BEGIN
  IF (NEW.id, NEW.tenant_id, NEW.run_id, NEW.node_id, NEW.node_type, NEW.token_key, NEW.attempt,
      NEW.iteration, NEW.data_origin, NEW.created_at)
     IS DISTINCT FROM
     (OLD.id, OLD.tenant_id, OLD.run_id, OLD.node_id, OLD.node_type, OLD.token_key, OLD.attempt,
      OLD.iteration, OLD.data_origin, OLD.created_at) THEN
    RAISE EXCEPTION USING ERRCODE = 'P0001', MESSAGE = 'POS_IMMUTABLE_COLUMN',
      DETAIL = 'step_executions identity columns never change';
  END IF;
  IF OLD.state IN ('COMPLETED', 'SKIPPED', 'WAIVED', 'FAILED', 'CANCELLED') THEN
    IF (to_jsonb(NEW) - ARRAY['superseded_by_step_id', 'updated_at', 'revision'])
         IS DISTINCT FROM (to_jsonb(OLD) - ARRAY['superseded_by_step_id', 'updated_at', 'revision'])
       OR (OLD.superseded_by_step_id IS NOT NULL
           AND NEW.superseded_by_step_id IS DISTINCT FROM OLD.superseded_by_step_id) THEN
      RAISE EXCEPTION USING ERRCODE = 'P0001', MESSAGE = 'POS_TERMINAL_STEP',
        DETAIL = 'a terminal step changes only superseded_by_step_id, once';
    END IF;
  END IF;
  RETURN NEW;
END
$$;

-- S10-DR-041/042: obligation instances are never deleted, their activation record never changes
-- and their status follows design §5.3.
CREATE OR REPLACE FUNCTION runtime.execution_obligations_guard() RETURNS trigger
LANGUAGE plpgsql SECURITY INVOKER SET search_path = pg_catalog AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION USING ERRCODE = 'P0001', MESSAGE = 'POS_IMMUTABLE_ROW',
      DETAIL = 'DELETE on public.execution_obligations';
  END IF;
  IF (NEW.id, NEW.tenant_id, NEW.run_id, NEW.obligation_key, NEW.instance_seq, NEW.lifecycle,
      NEW.applicability, NEW.activated_by_decision_id, NEW.activated_at,
      NEW.activated_obligation_revision, NEW.activating_rule_id, NEW.activating_facts,
      NEW.governing_source, NEW.waivable, NEW.reuse_policy, NEW.created_at)
     IS DISTINCT FROM
     (OLD.id, OLD.tenant_id, OLD.run_id, OLD.obligation_key, OLD.instance_seq, OLD.lifecycle,
      OLD.applicability, OLD.activated_by_decision_id, OLD.activated_at,
      OLD.activated_obligation_revision, OLD.activating_rule_id, OLD.activating_facts,
      OLD.governing_source, OLD.waivable, OLD.reuse_policy, OLD.created_at) THEN
    RAISE EXCEPTION USING ERRCODE = 'P0001', MESSAGE = 'POS_IMMUTABLE_COLUMN',
      DETAIL = 'execution_obligations activation columns never change';
  END IF;
  IF NEW.status IS DISTINCT FROM OLD.status AND NOT (
       (OLD.status = 'ACTIVE' AND NEW.status IN
          ('SATISFIED', 'WAIVED', 'RETIRED', 'TRANSFERRED', 'BREACHED'))
    OR (OLD.status = 'SATISFIED' AND NEW.status IN ('REQUIRES_REVIEW', 'TRANSFERRED'))
    OR (OLD.status = 'REQUIRES_REVIEW' AND NEW.status IN
          ('SATISFIED', 'ACTIVE', 'RETIRED', 'WAIVED', 'TRANSFERRED'))
    OR (OLD.status = 'BREACHED' AND NEW.status = 'RETIRED')) THEN
    RAISE EXCEPTION USING ERRCODE = 'P0001', MESSAGE = 'POS_OBLIGATION_TRANSITION',
      DETAIL = format('%s -> %s', OLD.status, NEW.status);
  END IF;
  IF NEW.status = 'WAIVED' AND OLD.status <> 'WAIVED' AND NOT NEW.waivable THEN
    RAISE EXCEPTION USING ERRCODE = 'P0001', MESSAGE = 'POS_OBLIGATION_TRANSITION',
      DETAIL = 'obligation is not waivable';
  END IF;
  -- Terminal statuses keep every column (WAIVED, RETIRED, TRANSFERRED).
  IF OLD.status IN ('WAIVED', 'RETIRED', 'TRANSFERRED')
     AND (to_jsonb(NEW) - ARRAY['updated_at', 'revision'])
         IS DISTINCT FROM (to_jsonb(OLD) - ARRAY['updated_at', 'revision']) THEN
    RAISE EXCEPTION USING ERRCODE = 'P0001', MESSAGE = 'POS_OBLIGATION_TRANSITION',
      DETAIL = format('%s is terminal', OLD.status);
  END IF;
  RETURN NEW;
END
$$;

SELECT kernel.ensure_trigger('public.execution_runs', 'execution_runs_pin_guard',
  'BEFORE UPDATE ON $table FOR EACH ROW EXECUTE FUNCTION runtime.execution_runs_pin_guard()');
SELECT kernel.ensure_trigger('public.step_executions', 'step_executions_terminal_guard',
  'BEFORE UPDATE ON $table FOR EACH ROW EXECUTE FUNCTION runtime.step_executions_terminal_guard()');
SELECT kernel.ensure_trigger('public.execution_obligations', 'execution_obligations_guard',
  'BEFORE UPDATE OR DELETE ON $table FOR EACH ROW EXECUTE FUNCTION runtime.execution_obligations_guard()');

-- ---------------------------------------------------------------------------------------------
-- RLS and grants: decisions and checkpoints insert-only; the rest mutable without DELETE (D-04).
SELECT kernel.apply_tenant_rls('public.execution_runs');
SELECT kernel.apply_tenant_rls('public.execution_variables');
SELECT kernel.apply_tenant_rls('public.step_executions');
SELECT kernel.apply_tenant_rls('public.decision_evaluations');
SELECT kernel.apply_tenant_rls('public.execution_obligations');
SELECT kernel.apply_tenant_rls('public.execution_checkpoints');
SELECT kernel.apply_tenant_rls('public.runtime_timers');

SELECT kernel.apply_mutable('public.execution_runs');
SELECT kernel.apply_mutable('public.step_executions');
SELECT kernel.apply_mutable('public.execution_obligations');
SELECT kernel.apply_mutable('public.runtime_timers');
SELECT kernel.apply_insert_only('public.decision_evaluations');
SELECT kernel.apply_insert_only('public.execution_checkpoints');

-- Variables are versioned rows: the only update flips the previous row's is_current.
REVOKE ALL ON public.execution_variables FROM pos_app;
GRANT SELECT, INSERT ON public.execution_variables TO pos_app;
GRANT UPDATE (is_current) ON public.execution_variables TO pos_app;
SELECT kernel.set_mutability('public.execution_variables', 'M');
