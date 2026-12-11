-- 0016_kernel_dead_letter
-- Dead-letter items (S02 design §3.5, §5.10; S02-DR-078, S02-DR-094, ADM-007, INT-009). Listed as
-- 0006 in the S02 plan; numbered by landing order (S02 design §3.12, S01-DR-061). Idempotent DDL
-- only.
--
-- One row per piece of work the kernel gave up on: a job after its last logical attempt (`JOB`), an
-- event delivery (`EVENT_DELIVERY`), an outbox fan-out after 10 attempts (`OUTBOX_FANOUT`) or the
-- processing of an inbound event (`INBOUND_EVENT`). Items of platform jobs have no tenant
-- (PA-S02-16): RLS hides them from pos_app, so only operators see them (ops CLI). Lifecycle:
-- OPEN → REPLAYING → RESOLVED, REPLAYING → OPEN when the replay fails again, OPEN → DISCARDED with a
-- reason. What failed never changes; the lifecycle columns and the failure of the latest attempt
-- do. Retention (kernel.dlq.purge, run as pos_kernel): RESOLVED and DISCARDED items are deleted
-- 90 days after `resolved_at`.
--
-- Two SECURITY DEFINER functions owned by pos_kernel (as kernel.enqueue_job, 0013) give pos_app
-- the two pieces it needs outside its grants, for the bound tenant only: putting a dead-lettered
-- outbox row back in the publisher's queue (replay of an OUTBOX_FANOUT item), and counting the
-- tenant's Graphile jobs (getBackgroundJobHealth). graphile_worker is resolved when they run.

SET LOCAL lock_timeout = '5s';
SET LOCAL statement_timeout = '5min';

CREATE TABLE IF NOT EXISTS kernel.dead_letter_items (
  id text NOT NULL CONSTRAINT dlq_id_ck CHECK (id ~ '^dlq_[0-7][0-9A-HJKMNP-TV-Z]{25}$'),
  -- NULL: a platform item (PA-S02-16).
  tenant_id text CONSTRAINT dlq_tenant_ck CHECK (tenant_id ~ '^tnt_[0-7][0-9A-HJKMNP-TV-Z]{25}$'),
  source_kind text NOT NULL CONSTRAINT dlq_source_kind_ck CHECK (
    source_kind IN ('JOB', 'EVENT_DELIVERY', 'OUTBOX_FANOUT', 'INBOUND_EVENT')),
  -- The task that failed; `outbox.publish` for fan-outs.
  task text NOT NULL CONSTRAINT dlq_task_ck CHECK (
    length(task) <= 128 AND task ~ '^[a-z][a-z0-9-]*(\.[a-z0-9-]+)+$'),
  consumer_key text CONSTRAINT dlq_consumer_key_ck CHECK (consumer_key ~ '^[a-z][A-Za-z0-9:._-]{2,159}$'),
  -- The logical job's key (printable ASCII, IDs only).
  job_key text CONSTRAINT dlq_job_key_ck CHECK (job_key ~ '^[!-~]{1,220}$'),
  outbox_event_id text
    CONSTRAINT dlq_outbox_event_ck CHECK (outbox_event_id ~ '^obx_[0-7][0-9A-HJKMNP-TV-Z]{25}$'),
  inbound_event_id text
    CONSTRAINT dlq_inbound_event_ck CHECK (inbound_event_id ~ '^ibe_[0-7][0-9A-HJKMNP-TV-Z]{25}$'),
  -- What a replay needs: the job payload as scheduled (≤ 32 KiB), for deliveries with a copy of the
  -- event. CONFIDENTIAL (§3.10): never logged, never listed.
  original_payload jsonb NOT NULL
    CONSTRAINT dlq_payload_ck CHECK (octet_length(original_payload::text) <= 131072),
  -- Logical attempts consumed by the latest run.
  attempts integer NOT NULL CONSTRAINT dlq_attempts_ck CHECK (attempts BETWEEN 0 AND 1000),
  first_failed_at timestamptz NOT NULL,
  last_failed_at timestamptz NOT NULL,
  -- A catalog code, TASK_TIMEOUT, WORKER_CRASH or PERMANENT:<CODE>; never a message.
  last_error_code text NOT NULL
    CONSTRAINT dlq_last_error_code_ck CHECK (last_error_code ~ '^[A-Za-z0-9_.:-]{1,80}$'),
  last_error_class text NOT NULL CONSTRAINT dlq_last_error_class_ck CHECK (
    last_error_class IN ('TRANSIENT', 'PERMANENT', 'TIMEOUT', 'CRASH')),
  error_fingerprint text NOT NULL
    CONSTRAINT dlq_error_fingerprint_ck CHECK (error_fingerprint ~ '^sha256:[0-9a-f]{64}$'),
  status text NOT NULL DEFAULT 'OPEN' CONSTRAINT dlq_status_ck CHECK (
    status IN ('OPEN', 'REPLAYING', 'RESOLVED', 'DISCARDED')),
  replay_count integer NOT NULL DEFAULT 0 CONSTRAINT dlq_replay_count_ck CHECK (replay_count >= 0),
  -- The discard reason (10–500 characters). CONFIDENTIAL.
  resolution_note text CONSTRAINT dlq_resolution_note_ck CHECK (
    char_length(resolution_note) BETWEEN 10 AND 500),
  -- `user:<accountId>`, `job:<jobKey>` or `ops:<operator>`. CONFIDENTIAL.
  resolved_by text CONSTRAINT dlq_resolved_by_ck CHECK (
    resolved_by ~ '^(user|agent|app|job|ops):' AND length(resolved_by) <= 400),
  resolved_at timestamptz,
  correlation_id text NOT NULL
    CONSTRAINT dlq_correlation_ck CHECK (correlation_id ~ '^cor_[0-7][0-9A-HJKMNP-TV-Z]{25}$'),
  data_origin text NOT NULL DEFAULT 'LIVE' CONSTRAINT dlq_data_origin_ck CHECK (
    data_origin IN ('LIVE', 'SYNTHETIC', 'SANDBOX', 'RETROSPECTIVE')),
  revision bigint NOT NULL DEFAULT 1 CONSTRAINT dlq_revision_ck CHECK (revision >= 1),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT dead_letter_items_pk PRIMARY KEY (id),
  -- Resolved and discarded items carry who closed them and when; open ones neither.
  CONSTRAINT dlq_resolution_ck CHECK (
    (status IN ('RESOLVED', 'DISCARDED')) = (resolved_at IS NOT NULL AND resolved_by IS NOT NULL)),
  CONSTRAINT dlq_discard_reason_ck CHECK (status <> 'DISCARDED' OR resolution_note IS NOT NULL),
  -- Only jobs run without a tenant; each source kind names what it failed on.
  CONSTRAINT dlq_source_ck CHECK (CASE source_kind
    WHEN 'JOB' THEN true
    WHEN 'EVENT_DELIVERY' THEN tenant_id IS NOT NULL AND consumer_key IS NOT NULL
      AND outbox_event_id IS NOT NULL
    WHEN 'OUTBOX_FANOUT' THEN tenant_id IS NOT NULL AND outbox_event_id IS NOT NULL
    WHEN 'INBOUND_EVENT' THEN tenant_id IS NOT NULL AND inbound_event_id IS NOT NULL
    ELSE false
  END)
);

CREATE INDEX IF NOT EXISTS dlq_tenant_idx
  ON kernel.dead_letter_items (tenant_id, status, created_at DESC);
CREATE INDEX IF NOT EXISTS dlq_platform_idx
  ON kernel.dead_letter_items (status, created_at) WHERE tenant_id IS NULL;
CREATE INDEX IF NOT EXISTS dlq_task_idx ON kernel.dead_letter_items (task, status);
CREATE INDEX IF NOT EXISTS dlq_purge_idx
  ON kernel.dead_letter_items (resolved_at) WHERE status IN ('RESOLVED', 'DISCARDED');
-- One live item per dead-lettered outbox row: a fan-out that fails again after a replay reopens it,
-- and a publication resolves it.
CREATE UNIQUE INDEX IF NOT EXISTS dlq_live_fanout_uq
  ON kernel.dead_letter_items (outbox_event_id)
  WHERE source_kind = 'OUTBOX_FANOUT' AND status IN ('OPEN', 'REPLAYING');

SELECT kernel.apply_kernel_table('kernel.dead_letter_items');
SELECT kernel.apply_mutable('kernel.dead_letter_items');
-- What failed never changes: the lifecycle and the latest failure are updated per column, and the
-- trigger holds every role to them.
REVOKE UPDATE ON kernel.dead_letter_items FROM pos_app;
GRANT UPDATE (status, replay_count, resolution_note, resolved_by, resolved_at, attempts,
  last_failed_at, last_error_code, last_error_class, error_fingerprint, revision, updated_at)
  ON kernel.dead_letter_items TO pos_app;
SELECT kernel.ensure_trigger('kernel.dead_letter_items', 'pos_status_only',
  'BEFORE UPDATE ON $table FOR EACH ROW EXECUTE FUNCTION kernel.reject_non_status_update('
  || '''status'', ''replay_count'', ''resolution_note'', ''resolved_by'', ''resolved_at'', '
  || '''attempts'', ''last_failed_at'', ''last_error_code'', ''last_error_class'', '
  || '''error_fingerprint'', ''revision'', ''updated_at'')');
-- pos_kernel records the publisher's fan-outs and platform jobs' items, replays and discards
-- platform items (ops CLI) and purges (kernel.dlq.purge).
GRANT SELECT, INSERT, DELETE ON kernel.dead_letter_items TO pos_kernel;
GRANT UPDATE (status, replay_count, resolution_note, resolved_by, resolved_at, attempts,
  last_failed_at, last_error_code, last_error_class, error_fingerprint, revision, updated_at)
  ON kernel.dead_letter_items TO pos_kernel;

-- Only the owner can grant EXECUTE, so pos_kernel creates the functions itself and needs CREATE on
-- the kernel schema for this migration only.
GRANT CREATE ON SCHEMA kernel TO pos_kernel;
SET LOCAL ROLE pos_kernel;

-- Replay of an OUTBOX_FANOUT item (§5.7: DEAD_LETTERED → PENDING, attempts 0): the bound tenant's
-- dead-lettered row is due again and the publisher is woken. `last_error_code` stays, so the
-- publisher knows to resolve the item once the row is published. False when the row is not the
-- bound tenant's, or not dead-lettered.
CREATE OR REPLACE FUNCTION kernel.requeue_outbox_event(p_event_id text) RETURNS boolean
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
DECLARE
  v_bound text := nullif(current_setting('app.tenant_id', true), '');
BEGIN
  IF v_bound IS NULL THEN
    RAISE EXCEPTION USING ERRCODE = '42501', MESSAGE = 'POS_TENANT_UNBOUND';
  END IF;
  UPDATE kernel.outbox_events
     SET status = 'PENDING', attempts = 0, available_at = now()
   WHERE id = p_event_id AND tenant_id = v_bound AND status = 'DEAD_LETTERED';
  IF NOT FOUND THEN
    RETURN false;
  END IF;
  PERFORM pg_notify('pos_outbox', '');
  RETURN true;
END
$$;

-- The bound tenant's Graphile jobs (getBackgroundJobHealth, S02 design §4.4): waiting (not locked,
-- attempts left), running (locked), given up by Graphile in the last 24 h, and the oldest run_at of
-- the jobs that are due. The tenant is the payload's `__pos.tenantId`; the predicate is the only
-- isolation here, so the caller cannot name another tenant.
CREATE OR REPLACE FUNCTION kernel.tenant_job_health()
RETURNS TABLE (pending bigint, running bigint, failed_last_24h bigint, oldest_due_at timestamptz)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
DECLARE
  v_bound text := nullif(current_setting('app.tenant_id', true), '');
BEGIN
  IF v_bound IS NULL THEN
    RAISE EXCEPTION USING ERRCODE = '42501', MESSAGE = 'POS_TENANT_UNBOUND';
  END IF;
  RETURN QUERY
    SELECT count(*) FILTER (WHERE j.locked_at IS NULL AND j.attempts < j.max_attempts),
           count(*) FILTER (WHERE j.locked_at IS NOT NULL),
           count(*) FILTER (WHERE j.locked_at IS NULL AND j.attempts >= j.max_attempts
                              AND j.updated_at >= now() - interval '24 hours'),
           min(j.run_at) FILTER (WHERE j.locked_at IS NULL AND j.attempts < j.max_attempts
                                   AND j.run_at <= now())
      FROM graphile_worker._private_jobs AS j
     WHERE j.payload -> '__pos' ->> 'tenantId' = v_bound;
END
$$;

REVOKE ALL ON FUNCTION kernel.requeue_outbox_event(text) FROM PUBLIC;
REVOKE ALL ON FUNCTION kernel.tenant_job_health() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION kernel.requeue_outbox_event(text) TO pos_app;
GRANT EXECUTE ON FUNCTION kernel.tenant_job_health() TO pos_app;

RESET ROLE;
REVOKE CREATE ON SCHEMA kernel FROM pos_kernel;
