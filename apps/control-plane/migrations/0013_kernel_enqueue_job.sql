-- 0013_kernel_enqueue_job
-- Job enqueue and cancel inside the caller's transaction (S02-DR-085, S02-DR-086; PRG-DEC-01 and
-- SPK-04 Q03, Q03b, Q04). graphile_worker belongs to pos_kernel and enables RLS without policies,
-- so pos_app holds no grant on it: it calls these two SECURITY DEFINER functions owned by
-- pos_kernel instead, and the job commits or rolls back with the caller's state change.
--
-- Both are plpgsql so that graphile_worker is resolved when they run: the migration runner installs
-- the Graphile schema after the migration files (installGraphileWorker).
--
-- The job payload is the kernel envelope `{ data, __pos }` (S02 design §5.9). A transaction bound to
-- a tenant may enqueue and cancel only that tenant's jobs (`__pos.tenantId`); pos_app may not use an
-- unbound transaction at all. Platform jobs (no tenant) come from pos_kernel sessions. Graphile job
-- keys are global, so the stored key is namespaced by tenant (`<tenantId>:<key>`, platform jobs
-- `platform:<key>`): one tenant can never replace or cancel another tenant's job.

SET LOCAL lock_timeout = '5s';
SET LOCAL statement_timeout = '5min';

-- Only the owner can grant EXECUTE, so pos_kernel creates the functions itself and needs CREATE on
-- the kernel schema for this migration only.
GRANT CREATE ON SCHEMA kernel TO pos_kernel;
SET LOCAL ROLE pos_kernel;

-- Adds one job and returns its Graphile job ID. The kernel scheduler validates the task payload
-- against the task's schema first; these checks keep a caller from bypassing it.
CREATE OR REPLACE FUNCTION kernel.enqueue_job(
  p_task text,
  p_payload jsonb,
  p_run_at timestamptz,
  p_job_key text,
  p_job_key_mode text,
  p_queue text,
  p_priority integer,
  p_max_attempts integer
) RETURNS bigint
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
DECLARE
  v_bound text := nullif(current_setting('app.tenant_id', true), '');
  v_meta jsonb;
  v_tenant text;
  v_job_id bigint;
BEGIN
  IF p_task IS NULL OR length(p_task) > 128 OR p_task !~ '^[a-z][a-z0-9-]*(\.[a-z0-9-]+)+$' THEN
    RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'POS_JOB_INVALID_TASK';
  END IF;
  IF p_payload IS NULL OR jsonb_typeof(p_payload) <> 'object' OR NOT p_payload ? 'data'
     OR jsonb_typeof(p_payload -> '__pos') IS DISTINCT FROM 'object' THEN
    RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'POS_JOB_INVALID_PAYLOAD';
  END IF;
  -- Backstop only: the scheduler limits `data` to 32 KiB of JSON; jsonb text adds spacing.
  IF octet_length(p_payload::text) > 65536 THEN
    RAISE EXCEPTION USING ERRCODE = '54000', MESSAGE = 'POS_JOB_PAYLOAD_TOO_LARGE';
  END IF;

  v_meta := p_payload -> '__pos';
  IF v_meta ? 'tenantId' AND jsonb_typeof(v_meta -> 'tenantId') NOT IN ('string', 'null') THEN
    RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'POS_JOB_INVALID_TENANT';
  END IF;
  v_tenant := v_meta ->> 'tenantId';
  IF v_tenant IS NOT NULL AND v_tenant !~ '^tnt_[0-7][0-9A-HJKMNP-TV-Z]{25}$' THEN
    RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'POS_JOB_INVALID_TENANT';
  END IF;
  IF v_bound IS NOT NULL AND v_tenant IS DISTINCT FROM v_bound THEN
    RAISE EXCEPTION USING ERRCODE = '42501', MESSAGE = 'POS_JOB_TENANT_MISMATCH';
  END IF;
  IF v_bound IS NULL AND session_user = 'pos_app' THEN
    RAISE EXCEPTION USING ERRCODE = '42501', MESSAGE = 'POS_JOB_TENANT_UNBOUND';
  END IF;

  IF p_job_key IS NOT NULL AND (length(p_job_key) > 256 OR p_job_key !~ '^[!-~]+$') THEN
    RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'POS_JOB_INVALID_KEY';
  END IF;
  IF coalesce(p_job_key_mode, 'replace') NOT IN ('replace', 'preserve_run_at', 'unsafe_dedupe') THEN
    RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'POS_JOB_INVALID_KEY_MODE';
  END IF;
  IF p_queue IS NOT NULL AND p_queue !~ '^[A-Za-z0-9][A-Za-z0-9:._-]{0,127}$' THEN
    RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'POS_JOB_INVALID_QUEUE';
  END IF;
  IF p_priority IS NOT NULL AND p_priority NOT BETWEEN -1000 AND 1000 THEN
    RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'POS_JOB_INVALID_PRIORITY';
  END IF;
  -- Physical attempts: Graphile's own retries cover crashes and failed hand-offs only (S02-DR-087).
  IF p_max_attempts IS NULL OR p_max_attempts NOT BETWEEN 1 AND 25 THEN
    RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'POS_JOB_INVALID_MAX_ATTEMPTS';
  END IF;

  SELECT j.id INTO v_job_id
    FROM graphile_worker.add_job(
      identifier => p_task,
      payload => p_payload::json,
      queue_name => p_queue,
      run_at => p_run_at,
      max_attempts => p_max_attempts,
      job_key => coalesce(v_tenant, 'platform') || ':' || p_job_key,
      priority => p_priority,
      job_key_mode => coalesce(p_job_key_mode, 'replace')
    ) AS j;
  RETURN v_job_id;
END
$$;

-- Cancels a job that has not started (S02-DR-086, PA-S02-03): the job with key p_job_key and its
-- logical retries `<p_job_key>#a2` … `#a25`, for the bound tenant (a pos_kernel session names the
-- tenant, or none for a platform job). Returns false when none is pending, or when one is running:
-- a running job is never cancelled, its handler re-checks state.
CREATE OR REPLACE FUNCTION kernel.cancel_job(p_job_key text, p_tenant_id text DEFAULT NULL)
RETURNS boolean
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
DECLARE
  v_bound text := nullif(current_setting('app.tenant_id', true), '');
  v_prefix text;
  v_keys text[];
  v_found integer;
  v_running integer;
BEGIN
  IF p_job_key IS NULL OR length(p_job_key) > 256 OR p_job_key !~ '^[!-~]+$' THEN
    RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'POS_JOB_INVALID_KEY';
  END IF;
  IF p_tenant_id IS NOT NULL AND p_tenant_id !~ '^tnt_[0-7][0-9A-HJKMNP-TV-Z]{25}$' THEN
    RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'POS_JOB_INVALID_TENANT';
  END IF;
  IF v_bound IS NOT NULL AND p_tenant_id IS NOT NULL AND p_tenant_id <> v_bound THEN
    RAISE EXCEPTION USING ERRCODE = '42501', MESSAGE = 'POS_JOB_TENANT_MISMATCH';
  END IF;
  IF v_bound IS NULL AND session_user = 'pos_app' THEN
    RAISE EXCEPTION USING ERRCODE = '42501', MESSAGE = 'POS_JOB_TENANT_UNBOUND';
  END IF;
  v_prefix := coalesce(v_bound, p_tenant_id, 'platform') || ':' || p_job_key;
  v_keys := ARRAY[v_prefix] || ARRAY(SELECT v_prefix || '#a' || n FROM generate_series(2, 25) AS n);

  -- The row locks keep workers from picking these jobs until the caller's transaction ends.
  SELECT count(*), count(*) FILTER (WHERE s.locked_at IS NOT NULL)
    INTO v_found, v_running
    FROM (
      SELECT j.locked_at FROM graphile_worker._private_jobs AS j
       WHERE j.key = ANY (v_keys)
         FOR UPDATE OF j
    ) AS s;
  IF v_found = 0 OR v_running > 0 THEN
    RETURN false;
  END IF;

  PERFORM graphile_worker.remove_job(j.key)
     FROM graphile_worker._private_jobs AS j
    WHERE j.key = ANY (v_keys);
  RETURN true;
END
$$;

REVOKE ALL ON FUNCTION kernel.enqueue_job(text, jsonb, timestamptz, text, text, text, integer, integer)
  FROM PUBLIC;
REVOKE ALL ON FUNCTION kernel.cancel_job(text, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION kernel.enqueue_job(text, jsonb, timestamptz, text, text, text, integer,
  integer) TO pos_app;
GRANT EXECUTE ON FUNCTION kernel.cancel_job(text, text) TO pos_app;

RESET ROLE;
REVOKE CREATE ON SCHEMA kernel FROM pos_kernel;
