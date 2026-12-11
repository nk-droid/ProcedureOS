-- 0006_tenancy_resolver_fn
-- Tenant resolution before a tenant is known (S03-DR-011, S03 design §5.2). pos_app cannot read
-- another tenant's rows or create tenants itself; it calls two SECURITY DEFINER functions owned by
-- pos_tenant_resolver (bootstrap-roles.sql), which may only read the identity columns of
-- tenants and tenant_installations and insert new rows. Seeding (settings, roles, policy v1) and
-- reactivation run afterwards as pos_app with the tenant bound (T03-006).

SET LOCAL lock_timeout = '5s';
SET LOCAL statement_timeout = '5min';

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'pos_tenant_resolver') THEN
    RAISE EXCEPTION 'role pos_tenant_resolver is missing: re-run apps/control-plane/db/bootstrap-roles.sql';
  END IF;
END
$$;

GRANT USAGE, CREATE ON SCHEMA tenancy TO pos_tenant_resolver;

REVOKE ALL ON public.tenants, public.tenant_installations FROM pos_tenant_resolver;
GRANT SELECT (id, cloud_id, environment, status) ON public.tenants TO pos_tenant_resolver;
GRANT INSERT (id, cloud_id, environment, provisioned_via, data_region, site_url)
  ON public.tenants TO pos_tenant_resolver;
GRANT SELECT (id, tenant_id, installation_id, installation_context, status)
  ON public.tenant_installations TO pos_tenant_resolver;
GRANT INSERT (id, tenant_id, installation_id, installation_context, product, app_id,
  environment_id, environment_type, app_version, provisioned_via, installed_at, api_base_url)
  ON public.tenant_installations TO pos_tenant_resolver;

SELECT kernel.ensure_policy('public.tenants', 'tenant_resolver', 'pos_tenant_resolver', 'true', 'true');
SELECT kernel.ensure_policy('public.tenant_installations', 'tenant_resolver', 'pos_tenant_resolver',
  'true', 'true');

SET LOCAL ROLE pos_tenant_resolver;

-- The tenant and installation behind a Forge installation, or no row.
CREATE OR REPLACE FUNCTION tenancy.resolve_installation(
  p_installation_id text,
  p_installation_context text
) RETURNS TABLE (
  tenant_id text,
  installation_id text,
  tenant_status text,
  installation_status text
)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
  SELECT t.id, i.id, t.status, i.status
    FROM public.tenant_installations i
    JOIN public.tenants t ON t.id = i.tenant_id
   WHERE i.installation_id = p_installation_id
     AND i.installation_context = p_installation_context
$$;

-- Creates the tenant for (cloud_id, environment) and the installation, each unless it exists
-- (S03-DR-005). IDs come from the caller's ULID generator; the flags say which were created.
-- Concurrent callers serialize on the unique indexes, so one tenant and one installation result.
CREATE OR REPLACE FUNCTION tenancy.provision_tenant(
  p_tenant_id text,
  p_cloud_id text,
  p_environment text,
  p_data_region text,
  p_site_url text,
  p_installation_row_id text,
  p_installation_id text,
  p_installation_context text,
  p_product text,
  p_app_id text,
  p_environment_id text,
  p_app_version text,
  p_api_base_url text,
  p_provisioned_via text
) RETURNS TABLE (
  tenant_id text,
  installation_id text,
  tenant_status text,
  tenant_created boolean,
  installation_created boolean
)
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
#variable_conflict use_column
DECLARE
  v_tenant_id text;
  v_tenant_status text;
  v_installation_id text;
  v_installation_tenant text;
BEGIN
  INSERT INTO public.tenants (id, cloud_id, environment, provisioned_via, data_region, site_url)
  VALUES (p_tenant_id, p_cloud_id, p_environment, p_provisioned_via, p_data_region, p_site_url)
  ON CONFLICT (cloud_id, environment) WHERE status <> 'DELETED' DO NOTHING;

  SELECT t.id, t.status INTO v_tenant_id, v_tenant_status
    FROM public.tenants t
   WHERE t.cloud_id = p_cloud_id AND t.environment = p_environment AND t.status <> 'DELETED';

  INSERT INTO public.tenant_installations (id, tenant_id, installation_id, installation_context,
    product, app_id, environment_id, environment_type, app_version, provisioned_via, installed_at,
    api_base_url)
  VALUES (p_installation_row_id, v_tenant_id, p_installation_id, p_installation_context,
    p_product, p_app_id, p_environment_id, p_environment, p_app_version, p_provisioned_via,
    CASE WHEN p_provisioned_via = 'LIFECYCLE_EVENT' THEN now() END, p_api_base_url)
  ON CONFLICT ON CONSTRAINT tenant_installations_identity_key DO NOTHING;

  SELECT i.id, i.tenant_id INTO v_installation_id, v_installation_tenant
    FROM public.tenant_installations i
   WHERE i.installation_id = p_installation_id
     AND i.installation_context = p_installation_context;

  -- The installation belongs to a deleted tenant (tombstones are never reused, S03-DR-008).
  IF v_installation_tenant <> v_tenant_id THEN
    RAISE EXCEPTION USING ERRCODE = 'P0001', MESSAGE = 'POS_INSTALLATION_OF_OTHER_TENANT',
      DETAIL = format('installation %s belongs to tenant %s', v_installation_id, v_installation_tenant);
  END IF;

  RETURN QUERY SELECT v_tenant_id, v_installation_id, v_tenant_status,
    v_tenant_id = p_tenant_id, v_installation_id = p_installation_row_id;
END
$$;

-- Only the owner can grant EXECUTE, so this stays under SET ROLE.
REVOKE ALL ON FUNCTION tenancy.resolve_installation(text, text) FROM PUBLIC;
REVOKE ALL ON FUNCTION tenancy.provision_tenant(text, text, text, text, text, text, text, text,
  text, text, text, text, text, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION tenancy.resolve_installation(text, text) TO pos_app;
GRANT EXECUTE ON FUNCTION tenancy.provision_tenant(text, text, text, text, text, text, text, text,
  text, text, text, text, text, text) TO pos_app;

RESET ROLE;
