-- 0014_kernel_feature_flags
-- Feature flag values (S02 design §3.6, §5.13; S02-DR-110/111). Listed as 0007 in the S02 plan;
-- numbered by landing order (S02 design §3.12, S01-DR-061). Idempotent DDL only.
--
-- A row is a tenant's override (tenant_id set) or the global value (tenant_id NULL). The app reads
-- its tenant's overrides and the global rows, and writes its tenant's overrides only, through
-- setFeatureFlag; global rows are written by operators (ops CLI), never by the app.

SET LOCAL lock_timeout = '5s';
SET LOCAL statement_timeout = '5min';

CREATE TABLE IF NOT EXISTS kernel.feature_flags (
  id text NOT NULL CONSTRAINT feature_flags_id_ck CHECK (id ~ '^ffl_[0-7][0-9A-HJKMNP-TV-Z]{25}$'),
  key text NOT NULL CONSTRAINT feature_flags_key_ck CHECK (
    length(key) <= 128 AND key ~ '^pos\.[a-z0-9]+(\.[a-zA-Z0-9]+)+$'),
  -- NULL: the global row (PA-S02-16).
  tenant_id text CONSTRAINT feature_flags_tenant_ck CHECK (tenant_id ~ '^tnt_[0-7][0-9A-HJKMNP-TV-Z]{25}$'),
  value jsonb NOT NULL CONSTRAINT feature_flags_value_ck CHECK (
    (value ->> 'type' = 'boolean' AND jsonb_typeof(value -> 'enabled') = 'boolean'
      AND value - ARRAY['type', 'enabled'] = '{}'::jsonb)
    OR (value ->> 'type' = 'variant' AND jsonb_typeof(value -> 'variant') = 'string'
      AND value ->> 'variant' ~ '^[a-z][a-zA-Z0-9_-]{0,63}$'
      AND value - ARRAY['type', 'variant'] = '{}'::jsonb)),
  -- CONFIDENTIAL (§3.10): never logged.
  reason text CONSTRAINT feature_flags_reason_ck CHECK (char_length(reason) <= 500),
  updated_by text NOT NULL CONSTRAINT feature_flags_updated_by_ck CHECK (
    updated_by ~ '^(user|agent|app|job|ops):' AND length(updated_by) <= 400),
  expires_at timestamptz,
  revision bigint NOT NULL DEFAULT 1 CONSTRAINT feature_flags_revision_ck CHECK (revision >= 1),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT feature_flags_pk PRIMARY KEY (id)
);

-- One global row and one override per tenant for each key.
CREATE UNIQUE INDEX IF NOT EXISTS ff_global_uq ON kernel.feature_flags (key) WHERE tenant_id IS NULL;
CREATE UNIQUE INDEX IF NOT EXISTS ff_tenant_uq
  ON kernel.feature_flags (tenant_id, key) WHERE tenant_id IS NOT NULL;

-- Every change evicts the key from each process's flag cache (§5.13, E-23). The payload is the key:
-- no tenant data.
SELECT kernel.ensure_trigger('kernel.feature_flags', 'feature_flags_notify',
  'AFTER INSERT OR UPDATE OR DELETE ON $table FOR EACH ROW EXECUTE FUNCTION kernel.notify_flags()');

-- Tenant isolation as for every kernel table: pos_app reads and writes its tenant's rows only.
SELECT kernel.apply_kernel_table('kernel.feature_flags');
-- Global rows are readable by every tenant. The policy is for SELECT only, so UPDATE and DELETE
-- still see tenant rows alone, and INSERT keeps the tenant check: global rows are read-only to the
-- app. (A single FOR ALL policy with `OR tenant_id IS NULL` would let the app delete them.)
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_policy
     WHERE polrelid = 'kernel.feature_flags'::regclass AND polname = 'global_read'
  ) THEN
    CREATE POLICY global_read ON kernel.feature_flags FOR SELECT TO pos_app
      USING (tenant_id IS NULL);
  END IF;
END
$$;

-- Class M with DELETE: deleting an override restores the global value or the default.
SELECT kernel.apply_mutable('kernel.feature_flags', allow_delete => true);
-- Identity columns never change: UPDATE is granted per column.
REVOKE UPDATE ON kernel.feature_flags FROM pos_app;
GRANT UPDATE (value, reason, updated_by, expires_at, revision, updated_at)
  ON kernel.feature_flags TO pos_app;
