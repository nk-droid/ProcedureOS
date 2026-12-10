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
END
$$;

GRANT pos_retention TO pos_kernel;

ALTER ROLE pos_migrator SET search_path = public, kernel;
ALTER ROLE pos_app SET search_path = public, kernel;
ALTER ROLE pos_kernel SET search_path = public, kernel;
ALTER ROLE pos_analytics_ro SET search_path = public, kernel;
ALTER ROLE pos_qa_readonly SET search_path = public, kernel;

REVOKE CREATE ON SCHEMA public FROM PUBLIC;
GRANT CREATE ON SCHEMA public TO pos_migrator;
