-- 0010_integration_jobs
-- Integration jobs: intent recorded before invoke, then dispatch, receipt and reconcile (S15 design
-- §3.2, §6; INT-006, S15-DR-052). The idempotency key is unique per (tenant, connection, operation)
-- and kept for the life of the row; a replay with the same request hash returns the existing job.
-- The business intent and its provenance are written once; pos_app updates only the dispatch
-- columns. Rows are permanent (architecture §8.8); pos_app never deletes. Listed as 0151 in the S15
-- plan; numbered by landing order (S01-DR-061). Idempotent DDL only.

SET LOCAL lock_timeout = '5s';
SET LOCAL statement_timeout = '5min';

CREATE TABLE IF NOT EXISTS public.integration_jobs (
  id text NOT NULL CONSTRAINT integration_jobs_id_ck CHECK (id ~ '^ijb_[0-7][0-9A-HJKMNP-TV-Z]{25}$'),
  tenant_id text NOT NULL CONSTRAINT integration_jobs_tenant_fk REFERENCES public.tenants (id),
  connection_id text NOT NULL,
  -- The provider that executes, captured at intent time.
  adapter_key text NOT NULL
    CONSTRAINT integration_jobs_adapter_key_ck CHECK (adapter_key ~ '^adapter:[a-z0-9][a-z0-9._-]{0,63}$'),
  adapter_version text NOT NULL
    CONSTRAINT integration_jobs_adapter_version_ck CHECK (
      adapter_version ~ '^(0|[1-9][0-9]{0,8})\.(0|[1-9][0-9]{0,8})\.(0|[1-9][0-9]{0,8})$'),
  -- e.g. 'jira.issue.create', 'jira.issue.property.set', 'external.qualification.apply'.
  operation text NOT NULL
    CONSTRAINT integration_jobs_operation_ck CHECK (
      operation ~ '^[a-z][a-z0-9]*(\.[a-z][a-zA-Z0-9]*){1,4}$' AND length(operation) <= 64),
  -- 'ik1:' + sha256 of the canonical business intent (S15 design §6.1).
  idempotency_key text NOT NULL
    CONSTRAINT integration_jobs_idempotency_key_ck CHECK (idempotency_key ~ '^ik[1-9]:[0-9a-f]{64}$'),
  -- sha256 over the canonical intent payload; guards payload drift (IDEMPOTENCY_KEY_REUSED).
  request_hash text NOT NULL
    CONSTRAINT integration_jobs_request_hash_ck CHECK (request_hash ~ '^sha256:[0-9a-f]{64}$'),
  -- Compact: IDs and the values ProcedureOS writes, never restricted content (NFR-SEC-011).
  intent jsonb NOT NULL
    CONSTRAINT integration_jobs_intent_ck CHECK (
      jsonb_typeof(intent) = 'object' AND octet_length(intent::text) <= 32768),
  -- IntegrationJobStatus (architecture §9).
  status text NOT NULL DEFAULT 'INTENT_RECORDED' CONSTRAINT integration_jobs_status_ck CHECK (status IN (
    'INTENT_RECORDED', 'DISPATCHED', 'SUCCEEDED', 'FAILED_RETRYABLE', 'FAILED_PERMANENT', 'UNKNOWN',
    'RECONCILED', 'DEAD_LETTERED')),
  principal_mode text NOT NULL
    CONSTRAINT integration_jobs_principal_mode_ck CHECK (principal_mode IN ('USER', 'APP')),
  -- Atlassian accountId of the authorizing user.
  on_behalf_of text
    CONSTRAINT integration_jobs_on_behalf_of_ck CHECK (on_behalf_of ~ '^[A-Za-z0-9][A-Za-z0-9:_-]{0,127}$'),
  authorizing_command_id text
    CONSTRAINT integration_jobs_command_ck CHECK (authorizing_command_id ~ '^[A-Za-z0-9][A-Za-z0-9_:-]{0,127}$'),
  -- e.g. 'runtime', 'deviation', 'industry/manufacturing', 'integration'.
  origin_module text NOT NULL
    CONSTRAINT integration_jobs_origin_module_ck CHECK (origin_module ~ '^[a-z][a-z0-9-]{1,31}(/[a-z][a-z0-9-]{1,31})?$'),
  origin_aggregate_type text NOT NULL
    CONSTRAINT integration_jobs_origin_type_ck CHECK (origin_aggregate_type ~ '^[a-z][a-z0-9_]{1,63}$'),
  origin_aggregate_id text NOT NULL
    CONSTRAINT integration_jobs_origin_id_ck CHECK (length(origin_aggregate_id) BETWEEN 1 AND 64),
  origin_revision bigint CONSTRAINT integration_jobs_origin_revision_ck CHECK (origin_revision >= 0),
  -- {decisionId, decisionRevision, obligationRevision, obligationKey?} (SRS §11.1.1).
  decision_ref jsonb
    CONSTRAINT integration_jobs_decision_ref_ck CHECK (
      decision_ref IS NULL
      OR (jsonb_typeof(decision_ref) = 'object'
          AND decision_ref ?& ARRAY['decisionId', 'decisionRevision', 'obligationRevision']
          AND decision_ref - ARRAY['decisionId', 'decisionRevision', 'obligationRevision',
            'obligationKey'] = '{}'::jsonb)),
  attempt_count integer NOT NULL DEFAULT 0,
  -- Configured 1–20; retryIntegrationJob raises it to attempt_count + 3 (S15 design §6.2).
  max_attempts integer NOT NULL DEFAULT 8
    CONSTRAINT integration_jobs_max_attempts_ck CHECK (max_attempts BETWEEN 1 AND 100),
  next_attempt_at timestamptz DEFAULT now(),
  -- The 2-minute claim lease of a DISPATCHED job.
  dispatch_lease_until timestamptz,
  last_attempt_at timestamptz,
  -- An ErrorCode or AWAITING_TOKEN, RECONCILE_UNSUPPORTED, CANCELLED_BY_ORIGIN, BREAKER_OPEN.
  last_error_code text
    CONSTRAINT integration_jobs_last_error_code_ck CHECK (last_error_code ~ '^[A-Z][A-Z0-9_]{1,63}$'),
  -- Sanitized {httpStatus?, retryAfterMs?, detailKey}; never upstream body text.
  last_error_detail jsonb
    CONSTRAINT integration_jobs_last_error_detail_ck CHECK (
      last_error_detail IS NULL
      OR (jsonb_typeof(last_error_detail) = 'object'
          AND last_error_detail - ARRAY['httpStatus', 'retryAfterMs', 'detailKey'] = '{}'::jsonb)),
  reconcile_attempts integer NOT NULL DEFAULT 0
    CONSTRAINT integration_jobs_reconcile_attempts_ck CHECK (reconcile_attempts BETWEEN 0 AND 100),
  next_reconcile_at timestamptz,
  -- e.g. the created issue ID.
  external_operation_id text
    CONSTRAINT integration_jobs_external_id_ck CHECK (length(external_operation_id) BETWEEN 1 AND 256),
  -- ActionReceipt (S15 design §4.6).
  receipt jsonb
    CONSTRAINT integration_jobs_receipt_ck CHECK (
      jsonb_typeof(receipt) = 'object' AND octet_length(receipt::text) <= 32768),
  -- S02 dead_letter_items reference.
  dead_letter_item_id text
    CONSTRAINT integration_jobs_dead_letter_ck CHECK (dead_letter_item_id ~ '^dlq_[0-7][0-9A-HJKMNP-TV-Z]{25}$'),
  correlation_id text NOT NULL
    CONSTRAINT integration_jobs_correlation_ck CHECK (correlation_id ~ '^cor_[0-7][0-9A-HJKMNP-TV-Z]{25}$'),
  causation_id text
    CONSTRAINT integration_jobs_causation_ck CHECK (length(causation_id) BETWEEN 1 AND 128),
  data_origin text NOT NULL DEFAULT 'LIVE' CONSTRAINT integration_jobs_data_origin_ck
    CHECK (data_origin IN ('LIVE', 'SYNTHETIC', 'SANDBOX', 'RETROSPECTIVE')),
  namespace text CONSTRAINT integration_jobs_namespace_ck CHECK (namespace ~ '^demo:[a-z0-9-]{1,40}$'),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  revision bigint NOT NULL DEFAULT 1 CONSTRAINT integration_jobs_revision_ck CHECK (revision >= 1),
  CONSTRAINT integration_jobs_pkey PRIMARY KEY (id),
  -- The job unique key (S15-DR-052, S15 design §10).
  CONSTRAINT integration_jobs_idempotency_key UNIQUE (tenant_id, connection_id, operation, idempotency_key),
  -- Target of the composite foreign keys in 0011.
  CONSTRAINT integration_jobs_tenant_key UNIQUE (tenant_id, id),
  CONSTRAINT integration_jobs_connection_fk FOREIGN KEY (tenant_id, connection_id)
    REFERENCES public.integration_connections (tenant_id, id),
  CONSTRAINT integration_jobs_attempts_ck CHECK (attempt_count BETWEEN 0 AND max_attempts),
  -- A user-mode job runs as its authorizing user.
  CONSTRAINT integration_jobs_on_behalf_ck CHECK (principal_mode = 'APP' OR on_behalf_of IS NOT NULL),
  CONSTRAINT integration_jobs_lease_ck CHECK (status <> 'DISPATCHED' OR dispatch_lease_until IS NOT NULL),
  CONSTRAINT integration_jobs_reconcile_ck CHECK (status <> 'UNKNOWN' OR next_reconcile_at IS NOT NULL)
);

-- Dispatch claim (FOR UPDATE SKIP LOCKED) and reconcile sweep (S15 design §6.3).
CREATE INDEX IF NOT EXISTS integration_jobs_due_idx
  ON public.integration_jobs (tenant_id, status, next_attempt_at)
  WHERE status IN ('INTENT_RECORDED', 'FAILED_RETRYABLE');
CREATE INDEX IF NOT EXISTS integration_jobs_reconcile_idx
  ON public.integration_jobs (tenant_id, status, next_reconcile_at) WHERE status = 'UNKNOWN';
CREATE INDEX IF NOT EXISTS integration_jobs_origin_idx
  ON public.integration_jobs (tenant_id, origin_aggregate_type, origin_aggregate_id);
-- Admin lists.
CREATE INDEX IF NOT EXISTS integration_jobs_recent_idx
  ON public.integration_jobs (tenant_id, status, updated_at DESC);
CREATE INDEX IF NOT EXISTS integration_jobs_correlation_idx
  ON public.integration_jobs (tenant_id, correlation_id);

-- ---------------------------------------------------------------------------------------------
SELECT kernel.apply_tenant_rls('public.integration_jobs');

-- Grants (class M, no DELETE). UPDATE covers the dispatch, receipt and reconcile columns only.
REVOKE ALL ON public.integration_jobs FROM pos_app;
GRANT SELECT, INSERT ON public.integration_jobs TO pos_app;
GRANT UPDATE (status, attempt_count, max_attempts, next_attempt_at, dispatch_lease_until,
  last_attempt_at, last_error_code, last_error_detail, reconcile_attempts, next_reconcile_at,
  external_operation_id, receipt, dead_letter_item_id, updated_at, revision)
  ON public.integration_jobs TO pos_app;

SELECT kernel.set_mutability('public.integration_jobs', 'M');
