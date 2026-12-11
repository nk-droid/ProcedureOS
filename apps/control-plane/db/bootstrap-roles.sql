-- ProcedureOS database roles (S02 design §3.8, S02-DR-055; S00 architecture §19.6).
-- Idempotent. Never sets passwords: credentials are injected by IaC/secret manager (S22) or, for
-- local development only, by tools/dev/compose/20-local-passwords.sql.
-- Initial version created by S01 for the local stack (T01-009); owned by S02 from 11 Dec.

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'pos_migrator') THEN
    CREATE ROLE pos_migrator LOGIN NOBYPASSRLS;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'pos_app') THEN
    CREATE ROLE pos_app LOGIN NOBYPASSRLS;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'pos_kernel') THEN
    CREATE ROLE pos_kernel LOGIN NOBYPASSRLS;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'pos_analytics_ro') THEN
    CREATE ROLE pos_analytics_ro LOGIN NOBYPASSRLS;
  END IF;
  -- R1: SYNTHETIC-namespace purge only, reached via SET ROLE from pos_kernel (T02-061, IF-57).
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'pos_retention') THEN
    CREATE ROLE pos_retention NOLOGIN NOBYPASSRLS;
  END IF;
  -- Test verification on dev/staging only (S21); never granted in production.
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'pos_qa_readonly') THEN
    CREATE ROLE pos_qa_readonly LOGIN NOBYPASSRLS;
  END IF;
  -- Owns the SECURITY DEFINER tenant resolution and provisioning functions (S03-DR-011).
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'pos_tenant_resolver') THEN
    CREATE ROLE pos_tenant_resolver NOLOGIN NOBYPASSRLS;
  END IF;
END
$$;

-- Fail closed if any ProcedureOS role can bypass RLS (S02-DR-055, NFR-SEC-001). Roles are never
-- altered here: an operator must fix a drifted role deliberately.
DO $$
DECLARE
  offending text;
BEGIN
  SELECT string_agg(rolname, ', ' ORDER BY rolname) INTO offending
  FROM pg_roles
  WHERE rolname LIKE 'pos\_%' AND (rolbypassrls OR rolsuper);
  IF offending IS NOT NULL THEN
    RAISE EXCEPTION 'ProcedureOS roles must be NOSUPERUSER NOBYPASSRLS: %', offending;
  END IF;
END
$$;

GRANT pos_retention TO pos_kernel;
-- The migration runner installs and upgrades the Graphile Worker schema as its owner pos_kernel
-- via SET ROLE (SPK-04 Q04, PRG-DEC-01). No inheritance: the migrator does not gain pos_kernel's
-- row access to kernel tables.
GRANT pos_kernel TO pos_migrator WITH INHERIT FALSE, SET TRUE;
-- Migrations create the resolver functions as their owner via SET ROLE (S03 T03-004).
GRANT pos_tenant_resolver TO pos_migrator WITH INHERIT FALSE, SET TRUE;

ALTER ROLE pos_migrator SET search_path = public, kernel;
ALTER ROLE pos_app SET search_path = public, kernel;
ALTER ROLE pos_kernel SET search_path = public, kernel;
ALTER ROLE pos_analytics_ro SET search_path = public, kernel;
ALTER ROLE pos_qa_readonly SET search_path = public, kernel;

-- A transaction left idle (e.g. a crashed handler holding locks) is terminated (T02-007).
ALTER ROLE pos_app SET idle_in_transaction_session_timeout = '60s';
ALTER ROLE pos_kernel SET idle_in_transaction_session_timeout = '60s';
ALTER ROLE pos_analytics_ro SET idle_in_transaction_session_timeout = '60s';
ALTER ROLE pos_qa_readonly SET idle_in_transaction_session_timeout = '60s';

-- The migrator creates the `kernel` and `graphile_worker` schemas (S02 design §3.7).
DO $$
BEGIN
  EXECUTE format('GRANT CREATE ON DATABASE %I TO pos_migrator', current_database());
END
$$;

REVOKE CREATE ON SCHEMA public FROM PUBLIC;
GRANT CREATE ON SCHEMA public TO pos_migrator;
