-- 0001_kernel_bootstrap.sql
-- Idempotent DDL only (S01-DR-061). Backfills are jobs, not migrations.
-- Kernel schema, immutability guard and the grant/RLS helpers every owner migration calls
-- (S02 design §3.7 and §3.9; S02-DR-052, S02-DR-056, S02-DR-057). Runs as pos_migrator.

SET LOCAL lock_timeout = '5s';
SET LOCAL statement_timeout = '5min';

CREATE SCHEMA IF NOT EXISTS kernel;
GRANT USAGE ON SCHEMA kernel TO pos_app, pos_kernel, pos_analytics_ro, pos_qa_readonly;

-- Audit ordering by insert (§3.7); CACHE 1 keeps sequence values contiguous per commit order.
CREATE SEQUENCE IF NOT EXISTS kernel.audit_events_seq AS bigint CACHE 1;
GRANT USAGE ON SEQUENCE kernel.audit_events_seq TO pos_app, pos_kernel;

-- ---------------------------------------------------------------------------------------------
-- Immutability guard (S02-DR-057). The only bypass is pos_retention with app.purge_run_id set
-- (R2 retention path, itself audited by S22).
CREATE OR REPLACE FUNCTION kernel.reject_mutation() RETURNS trigger
LANGUAGE plpgsql SECURITY INVOKER SET search_path = pg_catalog AS $$
BEGIN
  IF current_user = 'pos_retention'
     AND nullif(current_setting('app.purge_run_id', true), '') IS NOT NULL THEN
    IF TG_LEVEL = 'STATEMENT' THEN
      RETURN NULL;
    ELSIF TG_OP = 'DELETE' THEN
      RETURN OLD;
    END IF;
    RETURN NEW;
  END IF;
  RAISE EXCEPTION USING ERRCODE = 'P0001', MESSAGE = 'POS_IMMUTABLE_ROW',
    DETAIL = format('%s on %I.%I', TG_OP, TG_TABLE_SCHEMA, TG_TABLE_NAME);
END
$$;

-- Status-only updates (§3.9): any change outside the trigger's argument columns is rejected.
CREATE OR REPLACE FUNCTION kernel.reject_non_status_update() RETURNS trigger
LANGUAGE plpgsql SECURITY INVOKER SET search_path = pg_catalog AS $$
BEGIN
  IF (to_jsonb(NEW) - TG_ARGV::text[]) IS DISTINCT FROM (to_jsonb(OLD) - TG_ARGV::text[]) THEN
    RAISE EXCEPTION USING ERRCODE = 'P0001', MESSAGE = 'POS_IMMUTABLE_COLUMN',
      DETAIL = format('UPDATE on %I.%I outside %s', TG_TABLE_SCHEMA, TG_TABLE_NAME,
                      array_to_string(TG_ARGV, ', '));
  END IF;
  RETURN NEW;
END
$$;

-- ---------------------------------------------------------------------------------------------
-- Notifications (§5.7, §5.13). Payloads carry no tenant data.
CREATE OR REPLACE FUNCTION kernel.notify_outbox() RETURNS trigger
LANGUAGE plpgsql SECURITY INVOKER SET search_path = pg_catalog AS $$
BEGIN
  PERFORM pg_notify('pos_outbox', '');
  RETURN NULL;
END
$$;

CREATE OR REPLACE FUNCTION kernel.notify_flags() RETURNS trigger
LANGUAGE plpgsql SECURITY INVOKER SET search_path = pg_catalog AS $$
BEGIN
  PERFORM pg_notify('pos_flags', CASE WHEN TG_OP = 'DELETE' THEN OLD.key ELSE NEW.key END);
  RETURN NULL;
END
$$;

-- ---------------------------------------------------------------------------------------------
-- Helpers. Partitioned parents propagate to every existing partition; partitions created later
-- must be passed to the same helpers (e.g. by kernel.ensure_audit_partitions).

-- t and all of its partitions (a plain table yields itself).
CREATE OR REPLACE FUNCTION kernel.relation_tree(t regclass) RETURNS SETOF regclass
LANGUAGE sql STABLE SECURITY INVOKER SET search_path = pg_catalog AS $$
  SELECT t
  UNION
  SELECT relid FROM pg_partition_tree(t) WHERE relid IS NOT NULL
$$;

CREATE OR REPLACE FUNCTION kernel.set_mutability(t regclass, class text) RETURNS void
LANGUAGE plpgsql SECURITY INVOKER SET search_path = pg_catalog AS $$
BEGIN
  IF class NOT IN ('M', 'I', 'A') THEN
    RAISE EXCEPTION 'mutability class must be M, I or A, got %', class;
  END IF;
  EXECUTE format('COMMENT ON TABLE %s IS %L', t, 'pos:mutability=' || class);
END
$$;

CREATE OR REPLACE FUNCTION kernel.ensure_policy(
  t regclass, name text, roles text, using_expr text, check_expr text
) RETURNS void
LANGUAGE plpgsql SECURITY INVOKER SET search_path = pg_catalog AS $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_policy WHERE polrelid = t AND polname = name) THEN
    EXECUTE format('CREATE POLICY %I ON %s FOR ALL TO %s USING (%s) WITH CHECK (%s)',
                   name, t, roles, using_expr, check_expr);
  END IF;
END
$$;

CREATE OR REPLACE FUNCTION kernel.ensure_trigger(t regclass, name text, definition text)
RETURNS void
LANGUAGE plpgsql SECURITY INVOKER SET search_path = pg_catalog AS $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_trigger WHERE tgrelid = t AND tgname = name AND NOT tgisinternal
  ) THEN
    EXECUTE format('CREATE TRIGGER %I %s', name, replace(definition, '$table', t::text));
  END IF;
END
$$;

-- Tenant isolation (S02-DR-052): ENABLE + FORCE RLS and the tenant_isolation policy.
CREATE OR REPLACE FUNCTION kernel.apply_tenant_rls(t regclass) RETURNS void
LANGUAGE plpgsql SECURITY INVOKER SET search_path = pg_catalog AS $$
DECLARE
  rel regclass;
  predicate constant text := 'tenant_id = current_setting(''app.tenant_id'', true)';
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_attribute
    WHERE attrelid = t AND attname = 'tenant_id' AND attnum > 0 AND NOT attisdropped
  ) THEN
    RAISE EXCEPTION USING ERRCODE = '42703', MESSAGE = 'POS_NO_TENANT_COLUMN',
      DETAIL = format('%s has no tenant_id column', t);
  END IF;
  FOR rel IN SELECT * FROM kernel.relation_tree(t) LOOP
    EXECUTE format('ALTER TABLE %s ENABLE ROW LEVEL SECURITY', rel);
    EXECUTE format('ALTER TABLE %s FORCE ROW LEVEL SECURITY', rel);
    PERFORM kernel.ensure_policy(rel, 'tenant_isolation', 'pos_app, pos_analytics_ro',
                                 predicate, predicate);
  END LOOP;
END
$$;

-- Kernel tables: tenant RLS plus a permissive policy for pos_kernel (publisher, purges, sweeper).
CREATE OR REPLACE FUNCTION kernel.apply_kernel_table(t regclass) RETURNS void
LANGUAGE plpgsql SECURITY INVOKER SET search_path = pg_catalog AS $$
DECLARE
  rel regclass;
BEGIN
  PERFORM kernel.apply_tenant_rls(t);
  FOR rel IN SELECT * FROM kernel.relation_tree(t) LOOP
    PERFORM kernel.ensure_policy(rel, 'kernel_all', 'pos_kernel', 'true', 'true');
  END LOOP;
END
$$;

-- Class M: pos_app may SELECT, INSERT, UPDATE and optionally DELETE.
CREATE OR REPLACE FUNCTION kernel.apply_mutable(t regclass, allow_delete boolean DEFAULT false)
RETURNS void
LANGUAGE plpgsql SECURITY INVOKER SET search_path = pg_catalog AS $$
DECLARE
  rel regclass;
BEGIN
  FOR rel IN SELECT * FROM kernel.relation_tree(t) LOOP
    EXECUTE format('GRANT SELECT, INSERT, UPDATE ON %s TO pos_app', rel);
    IF allow_delete THEN
      EXECUTE format('GRANT DELETE ON %s TO pos_app', rel);
    ELSE
      EXECUTE format('REVOKE DELETE ON %s FROM pos_app', rel);
    END IF;
    EXECUTE format('REVOKE TRUNCATE ON %s FROM pos_app', rel);
  END LOOP;
  PERFORM kernel.set_mutability(t, 'M');
END
$$;

-- Shared body of classes I and A: insert and read only, enforced by grants and triggers.
CREATE OR REPLACE FUNCTION kernel.apply_immutable(t regclass, class text) RETURNS void
LANGUAGE plpgsql SECURITY INVOKER SET search_path = pg_catalog AS $$
DECLARE
  rel regclass;
BEGIN
  FOR rel IN SELECT * FROM kernel.relation_tree(t) LOOP
    EXECUTE format('GRANT SELECT, INSERT ON %s TO pos_app', rel);
    EXECUTE format('REVOKE UPDATE, DELETE, TRUNCATE ON %s FROM pos_app, pos_kernel', rel);
    -- Row triggers on a partitioned parent are cloned to partitions; statement triggers are not.
    IF rel = t THEN
      PERFORM kernel.ensure_trigger(rel, 'pos_no_update',
        'BEFORE UPDATE OR DELETE ON $table FOR EACH ROW EXECUTE FUNCTION kernel.reject_mutation()');
    END IF;
    PERFORM kernel.ensure_trigger(rel, 'pos_no_truncate',
      'BEFORE TRUNCATE ON $table FOR EACH STATEMENT EXECUTE FUNCTION kernel.reject_mutation()');
  END LOOP;
  PERFORM kernel.set_mutability(t, class);
END
$$;

-- Class I (INV-02): rows are never updated or deleted after insert.
CREATE OR REPLACE FUNCTION kernel.apply_insert_only(t regclass) RETURNS void
LANGUAGE sql SECURITY INVOKER SET search_path = pg_catalog AS $$
  SELECT kernel.apply_immutable(t, 'I')
$$;

-- Class A (INV-15, AUD-002): append-only ledgers; differs from I only in catalog metadata.
CREATE OR REPLACE FUNCTION kernel.apply_append_only(t regclass) RETURNS void
LANGUAGE sql SECURITY INVOKER SET search_path = pg_catalog AS $$
  SELECT kernel.apply_immutable(t, 'A')
$$;

-- Class M restricted to status columns: pos_app inserts, pos_kernel updates only `cols`.
CREATE OR REPLACE FUNCTION kernel.apply_status_only_update(t regclass, cols text[])
RETURNS void
LANGUAGE plpgsql SECURITY INVOKER SET search_path = pg_catalog AS $$
DECLARE
  rel regclass;
  col text;
BEGIN
  IF cols IS NULL OR cardinality(cols) = 0 THEN
    RAISE EXCEPTION 'apply_status_only_update needs at least one column';
  END IF;
  FOREACH col IN ARRAY cols LOOP
    IF NOT EXISTS (
      SELECT 1 FROM pg_attribute
      WHERE attrelid = t AND attname = col AND attnum > 0 AND NOT attisdropped
    ) THEN
      RAISE EXCEPTION USING ERRCODE = '42703', MESSAGE = 'POS_UNKNOWN_STATUS_COLUMN',
        DETAIL = format('%s has no column %s', t, col);
    END IF;
  END LOOP;
  FOR rel IN SELECT * FROM kernel.relation_tree(t) LOOP
    EXECUTE format('GRANT SELECT, INSERT ON %s TO pos_app', rel);
    EXECUTE format('REVOKE UPDATE, DELETE, TRUNCATE ON %s FROM pos_app', rel);
    EXECUTE format('REVOKE UPDATE ON %s FROM pos_kernel', rel);
    EXECUTE format('GRANT SELECT, UPDATE (%s) ON %s TO pos_kernel',
                   (SELECT string_agg(format('%I', c), ', ') FROM unnest(cols) AS c), rel);
  END LOOP;
  PERFORM kernel.ensure_trigger(t, 'pos_status_only',
    format('BEFORE UPDATE ON $table FOR EACH ROW EXECUTE FUNCTION kernel.reject_non_status_update(%s)',
           (SELECT string_agg(quote_literal(c), ', ') FROM unnest(cols) AS c)));
  PERFORM kernel.set_mutability(t, 'M');
END
$$;

-- Helpers are DDL tools for owner migrations only.
REVOKE EXECUTE ON ALL FUNCTIONS IN SCHEMA kernel FROM PUBLIC;
