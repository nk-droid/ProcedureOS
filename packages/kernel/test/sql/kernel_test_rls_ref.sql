-- Test-only reference tenant table for the cross-tenant harness (T02-011). Applied to test
-- databases through createTestDatabase({ setupSql }); never part of the migrations.
CREATE TABLE IF NOT EXISTS public.kernel_test_rls_ref (
  id text PRIMARY KEY,
  tenant_id text NOT NULL CHECK (tenant_id ~ '^tnt_[0-9A-HJKMNP-TV-Z]{26}$'),
  label text NOT NULL,
  revision int NOT NULL DEFAULT 1,
  updated_at timestamptz NOT NULL DEFAULT now()
);
SELECT kernel.apply_tenant_rls('public.kernel_test_rls_ref');
SELECT kernel.apply_mutable('public.kernel_test_rls_ref', true);
