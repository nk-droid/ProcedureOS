-- 0003_kernel_idempotency
-- Idempotency records (S02 design §3.1, §5.4; S02-DR-040..045). Listed as 0002 in the S02 plan;
-- numbered by landing order (S02 design §3.12, S01-DR-061). Idempotent DDL only.

SET LOCAL lock_timeout = '5s';
SET LOCAL statement_timeout = '5min';

CREATE TABLE IF NOT EXISTS kernel.idempotency_records (
  tenant_id text NOT NULL
    CONSTRAINT idempotency_tenant_ck CHECK (tenant_id ~ '^tnt_[0-7][0-9A-HJKMNP-TV-Z]{25}$'),
  principal_key text NOT NULL CONSTRAINT idempotency_principal_key_ck CHECK (
    length(principal_key) <= 200
    AND principal_key ~ '^(USER:.+|AGENT:(ROVO|MCP):.+|APP:[A-Z_]+|SYSTEM_JOB:.+)$'),
  command text NOT NULL CONSTRAINT idempotency_command_ck CHECK (command ~ '^[a-z][a-zA-Z0-9]{1,63}$'),
  idempotency_key text NOT NULL
    CONSTRAINT idempotency_key_ck CHECK (idempotency_key ~ '^[A-Za-z0-9_.:-]{8,128}$'),
  request_hash text NOT NULL
    CONSTRAINT idempotency_request_hash_ck CHECK (request_hash ~ '^sha256:[0-9a-f]{64}$'),
  command_id text NOT NULL
    CONSTRAINT idempotency_command_id_ck CHECK (command_id ~ '^[0-7][0-9A-HJKMNP-TV-Z]{25}$'),
  response_status smallint CONSTRAINT idempotency_response_status_ck CHECK (response_status IN (200, 202)),
  response_body jsonb CONSTRAINT idempotency_response_body_ck CHECK (jsonb_typeof(response_body) = 'object'),
  response_bytes integer NOT NULL DEFAULT 0
    CONSTRAINT idempotency_response_bytes_ck CHECK (response_bytes BETWEEN 0 AND 65536),
  retention text NOT NULL DEFAULT 'P7D'
    CONSTRAINT idempotency_retention_ck CHECK (retention IN ('P7D', 'PERMANENT')),
  correlation_id text NOT NULL
    CONSTRAINT idempotency_correlation_ck CHECK (correlation_id ~ '^cor_[0-7][0-9A-HJKMNP-TV-Z]{25}$'),
  created_at timestamptz NOT NULL DEFAULT now(),
  expires_at timestamptz,
  CONSTRAINT idempotency_records_pk PRIMARY KEY (tenant_id, principal_key, command, idempotency_key),
  CONSTRAINT idempotency_expiry_ck CHECK ((retention = 'PERMANENT') = (expires_at IS NULL)),
  CONSTRAINT idempotency_response_ck CHECK (
    (response_body IS NULL) = (response_status IS NULL)
    AND (response_body IS NOT NULL OR response_bytes = 0))
);

-- Hourly purge of P7D rows (S02-DR-045).
CREATE INDEX IF NOT EXISTS idempotency_records_expiry_idx
  ON kernel.idempotency_records (expires_at) WHERE expires_at IS NOT NULL;

-- Complete once (§3.1): a placeholder gains its response exactly once; nothing else changes.
CREATE OR REPLACE FUNCTION kernel.idempotency_complete_once() RETURNS trigger
LANGUAGE plpgsql SECURITY INVOKER SET search_path = pg_catalog AS $$
DECLARE
  response constant text[] := ARRAY['response_status', 'response_body', 'response_bytes'];
BEGIN
  IF OLD.response_body IS NOT NULL OR NEW.response_body IS NULL
     OR (to_jsonb(NEW) - response) IS DISTINCT FROM (to_jsonb(OLD) - response) THEN
    RAISE EXCEPTION USING ERRCODE = 'P0001', MESSAGE = 'POS_IMMUTABLE_ROW',
      DETAIL = format('UPDATE on %I.%I may only complete a placeholder once',
                      TG_TABLE_SCHEMA, TG_TABLE_NAME);
  END IF;
  RETURN NEW;
END
$$;

-- Only completed successes commit (S02-DR-043). Fires at commit for each inserted placeholder and
-- re-reads it: the NEW of an INSERT event is the placeholder, not the row as completed later.
CREATE OR REPLACE FUNCTION kernel.idempotency_assert_complete() RETURNS trigger
LANGUAGE plpgsql SECURITY INVOKER SET search_path = pg_catalog AS $$
BEGIN
  IF EXISTS (
    SELECT 1 FROM kernel.idempotency_records r
     WHERE r.tenant_id = NEW.tenant_id AND r.principal_key = NEW.principal_key
       AND r.command = NEW.command AND r.idempotency_key = NEW.idempotency_key
       AND r.response_body IS NULL
  ) THEN
    RAISE EXCEPTION USING ERRCODE = 'P0001', MESSAGE = 'POS_IDEMPOTENCY_INCOMPLETE',
      DETAIL = format('%s committed without a response', NEW.command);
  END IF;
  RETURN NULL;
END
$$;

SELECT kernel.ensure_trigger('kernel.idempotency_records', 'idempotency_complete_once',
  'BEFORE UPDATE ON $table FOR EACH ROW EXECUTE FUNCTION kernel.idempotency_complete_once()');
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_trigger
     WHERE tgrelid = 'kernel.idempotency_records'::regclass
       AND tgname = 'idempotency_assert_complete' AND NOT tgisinternal
  ) THEN
    CREATE CONSTRAINT TRIGGER idempotency_assert_complete
      AFTER INSERT ON kernel.idempotency_records
      DEFERRABLE INITIALLY DEFERRED
      FOR EACH ROW EXECUTE FUNCTION kernel.idempotency_assert_complete();
  END IF;
END
$$;

SELECT kernel.apply_kernel_table('kernel.idempotency_records');
SELECT kernel.apply_mutable('kernel.idempotency_records');
-- Purge (S02-DR-045) runs as pos_kernel through its kernel_all policy.
GRANT SELECT, DELETE ON kernel.idempotency_records TO pos_kernel;
REVOKE INSERT, UPDATE, TRUNCATE ON kernel.idempotency_records FROM pos_kernel;
