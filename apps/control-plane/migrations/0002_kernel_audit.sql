-- 0002_kernel_audit
-- Audit store (S02 design §3.4; AUD-002/003, S02-DR-070/075/079, INV-15). Listed as 0005 in the
-- S02 plan; numbered by landing order (S02 design §3.12, S01-DR-061). Idempotent DDL only.

CREATE TABLE IF NOT EXISTS kernel.audit_events (
  id text NOT NULL CONSTRAINT audit_id_ck CHECK (id ~ '^aud_[0-7][0-9A-HJKMNP-TV-Z]{25}$'),
  seq bigint NOT NULL DEFAULT nextval('kernel.audit_events_seq'),
  tenant_id text NOT NULL
    CONSTRAINT audit_tenant_ck CHECK (tenant_id ~ '^tnt_[0-7][0-9A-HJKMNP-TV-Z]{25}$'),
  occurred_at timestamptz NOT NULL,
  recorded_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  kind text NOT NULL CONSTRAINT audit_kind_ck
    CHECK (kind IN ('COMMAND', 'TRANSITION', 'REJECTION', 'SYSTEM', 'ADMIN', 'READ', 'SECURITY')),
  action text NOT NULL CONSTRAINT audit_action_ck
    CHECK (length(action) <= 128 AND action ~ '^[a-z][a-zA-Z0-9]*(\.[a-zA-Z0-9]+)*$'),
  result text NOT NULL CONSTRAINT audit_result_ck CHECK (result IN ('SUCCEEDED', 'REJECTED', 'ERROR')),
  error_code text CONSTRAINT audit_error_code_format_ck CHECK (error_code ~ '^[A-Z][A-Z_]{1,63}$'),
  rejection_stage text CONSTRAINT audit_rejection_stage_ck CHECK (rejection_stage ~ '^S([2-9]|1[0-4])$'),
  principal_type text NOT NULL CONSTRAINT audit_principal_type_ck
    CHECK (principal_type IN ('USER', 'AGENT_ON_BEHALF_OF_USER', 'APP', 'SYSTEM_JOB')),
  principal_ref text NOT NULL CONSTRAINT audit_principal_ref_ck CHECK (length(principal_ref) BETWEEN 1 AND 256),
  on_behalf_of text CONSTRAINT audit_on_behalf_of_ck CHECK (length(on_behalf_of) <= 128),
  agent text CONSTRAINT audit_agent_ck CHECK (agent IN ('ROVO', 'MCP')),
  tool_key text CONSTRAINT audit_tool_key_ck CHECK (length(tool_key) <= 128),
  surface text NOT NULL CONSTRAINT audit_surface_ck CHECK (surface ~ '^[A-Z][A-Z_]{1,31}$'),
  controlled boolean NOT NULL DEFAULT false,
  evaluated_principal text CONSTRAINT audit_evaluated_principal_ck CHECK (length(evaluated_principal) <= 256),
  authz_policy_version_id text CONSTRAINT audit_authz_policy_ck CHECK (length(authz_policy_version_id) <= 64),
  via_delegation_id text CONSTRAINT audit_delegation_ck CHECK (via_delegation_id ~ '^dlg_[0-7][0-9A-HJKMNP-TV-Z]{25}$'),
  -- Reason codes only: at most 16, each 1-64 of [A-Za-z0-9_.:-] (no free text).
  authz_reasons text[] CONSTRAINT audit_authz_reasons_ck
    CHECK (cardinality(authz_reasons) <= 16 AND (cardinality(authz_reasons) = 0
           OR array_to_string(authz_reasons, ',') ~ '^[A-Za-z0-9_.:-]{1,64}(,[A-Za-z0-9_.:-]{1,64})*$')),
  command text CONSTRAINT audit_command_ck CHECK (length(command) <= 128),
  command_id text CONSTRAINT audit_command_id_ck CHECK (length(command_id) <= 64),
  aggregate_type text CONSTRAINT audit_aggregate_type_ck CHECK (aggregate_type ~ '^[a-z][a-z0-9_]{1,63}$'),
  aggregate_id text CONSTRAINT audit_aggregate_id_ck CHECK (length(aggregate_id) <= 64),
  aggregate_revision bigint CONSTRAINT audit_aggregate_revision_ck CHECK (aggregate_revision >= 0),
  before_ref jsonb CONSTRAINT audit_before_ref_ck CHECK (jsonb_typeof(before_ref) = 'object'),
  after_ref jsonb CONSTRAINT audit_after_ref_ck CHECK (jsonb_typeof(after_ref) = 'object'),
  execution_id text CONSTRAINT audit_execution_ck CHECK (execution_id ~ '^run_[0-7][0-9A-HJKMNP-TV-Z]{25}$'),
  procedure_id text CONSTRAINT audit_procedure_ck CHECK (procedure_id ~ '^prc_[0-7][0-9A-HJKMNP-TV-Z]{25}$'),
  procedure_version_id text
    CONSTRAINT audit_procedure_version_ck CHECK (procedure_version_id ~ '^pv_[0-7][0-9A-HJKMNP-TV-Z]{25}$'),
  subject_refs jsonb NOT NULL DEFAULT '[]'::jsonb CONSTRAINT audit_subject_refs_ck
    CHECK (jsonb_typeof(subject_refs) = 'array' AND jsonb_array_length(subject_refs) <= 16),
  correlation_id text NOT NULL
    CONSTRAINT audit_correlation_ck CHECK (correlation_id ~ '^cor_[0-7][0-9A-HJKMNP-TV-Z]{25}$'),
  causation_id text CONSTRAINT audit_causation_ck CHECK (length(causation_id) <= 64),
  request_hash text CONSTRAINT audit_request_hash_ck CHECK (request_hash ~ '^sha256:[0-9a-f]{64}$'),
  field_errors jsonb CONSTRAINT audit_field_errors_ck
    CHECK (jsonb_typeof(field_errors) = 'array' AND jsonb_array_length(field_errors) <= 50),
  payload jsonb CONSTRAINT audit_payload_size_ck CHECK (octet_length(payload::text) <= 8192),
  payload_schema text CONSTRAINT audit_payload_schema_ck CHECK (payload_schema ~ '^[a-z][a-zA-Z0-9.]*@[1-9][0-9]*$'),
  data_origin text NOT NULL
    CONSTRAINT audit_data_origin_ck CHECK (data_origin IN ('LIVE', 'SYNTHETIC', 'SANDBOX', 'RETROSPECTIVE')),
  namespace text CONSTRAINT audit_namespace_ck CHECK (namespace ~ '^demo:[a-z0-9-]{1,40}$'),
  event_hash text NOT NULL CONSTRAINT audit_event_hash_ck CHECK (event_hash ~ '^sha256:[0-9a-f]{64}$'),
  CONSTRAINT audit_events_pk PRIMARY KEY (id, occurred_at),
  CONSTRAINT audit_events_seq_uq UNIQUE (seq, occurred_at),
  CONSTRAINT audit_result_error_ck CHECK ((result = 'SUCCEEDED') = (error_code IS NULL)),
  CONSTRAINT audit_rejection_ck CHECK (kind <> 'REJECTION' OR rejection_stage IS NOT NULL),
  CONSTRAINT audit_payload_pair_ck CHECK ((payload IS NULL) = (payload_schema IS NULL)),
  -- IAM-007 backstop (S02-DR-079): the writer refuses first; this guards against regressions.
  CONSTRAINT audit_controlled_authz_ck CHECK (
    NOT controlled OR kind <> 'COMMAND'
    OR (authz_policy_version_id IS NOT NULL AND evaluated_principal IS NOT NULL))
) PARTITION BY RANGE (occurred_at);

CREATE TABLE IF NOT EXISTS kernel.audit_events_default PARTITION OF kernel.audit_events DEFAULT;

CREATE INDEX IF NOT EXISTS audit_events_aggregate_ix
  ON kernel.audit_events (tenant_id, aggregate_type, aggregate_id, occurred_at, seq);
CREATE INDEX IF NOT EXISTS audit_events_correlation_ix
  ON kernel.audit_events (tenant_id, correlation_id, occurred_at, seq);
CREATE INDEX IF NOT EXISTS audit_events_execution_ix
  ON kernel.audit_events (tenant_id, execution_id, occurred_at, seq) WHERE execution_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS audit_events_procedure_version_ix
  ON kernel.audit_events (tenant_id, procedure_version_id, occurred_at, seq)
  WHERE procedure_version_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS audit_events_principal_ix
  ON kernel.audit_events (tenant_id, principal_ref, occurred_at, seq);
CREATE INDEX IF NOT EXISTS audit_events_action_ix
  ON kernel.audit_events (tenant_id, action, occurred_at, seq);
CREATE INDEX IF NOT EXISTS audit_events_time_ix ON kernel.audit_events (tenant_id, occurred_at, seq);
CREATE INDEX IF NOT EXISTS audit_events_export_ix ON kernel.audit_events (tenant_id, seq);
CREATE INDEX IF NOT EXISTS audit_events_subjects_ix
  ON kernel.audit_events USING gin (subject_refs jsonb_path_ops);

-- ---------------------------------------------------------------------------------------------
-- Partition maintenance (S02-DR-070). Creates the current month and `months` future months, then
-- re-applies RLS, grants and append-only triggers to every partition. The cron task
-- `kernel.partitions.ensure` runs it as pos_kernel; only the table owner may add partitions, so
-- it runs as its owner (pos_migrator) with a pinned search_path. Returns partitions created.
-- ---------------------------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION kernel.ensure_audit_partitions(months int) RETURNS int
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
DECLARE
  first_month date := date_trunc('month', now() AT TIME ZONE 'UTC')::date;
  month_start date;
  partition_name text;
  rel regclass;
  created int := 0;
BEGIN
  IF months IS NULL OR months < 0 OR months > 24 THEN
    RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'POS_INVALID_PARTITION_MONTHS',
      DETAIL = 'months must be between 0 and 24';
  END IF;
  FOR i IN 0..months LOOP
    month_start := (first_month + make_interval(months => i))::date;
    partition_name := format('audit_events_y%sm%s', to_char(month_start, 'YYYY'), to_char(month_start, 'MM'));
    IF to_regclass(format('kernel.%I', partition_name)) IS NULL THEN
      EXECUTE format(
        'CREATE TABLE kernel.%I PARTITION OF kernel.audit_events FOR VALUES FROM (%L) TO (%L)',
        partition_name,
        to_char(month_start, 'YYYY-MM-DD') || ' 00:00:00+00',
        to_char((month_start + interval '1 month')::date, 'YYYY-MM-DD') || ' 00:00:00+00');
      created := created + 1;
    END IF;
  END LOOP;
  PERFORM kernel.apply_kernel_table('kernel.audit_events');
  PERFORM kernel.apply_append_only('kernel.audit_events');
  FOR rel IN SELECT * FROM kernel.relation_tree('kernel.audit_events') LOOP
    EXECUTE format('GRANT SELECT, INSERT ON %s TO pos_kernel', rel);
  END LOOP;
  RETURN created;
END
$$;

REVOKE EXECUTE ON FUNCTION kernel.ensure_audit_partitions(int) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION kernel.ensure_audit_partitions(int) TO pos_kernel;

SELECT kernel.ensure_audit_partitions(3);
