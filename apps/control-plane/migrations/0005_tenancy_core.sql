-- 0005_tenancy_core
-- Tenancy core (S03 design §3.1–3.4; S03-DR-001/002/011/012/013/018/019/021). Tenants are keyed
-- by (cloud_id, environment); every other table carries tenant_id under forced RLS. Tenants and
-- installations are created only by the resolver functions in 0006; pos_app updates the
-- lifecycle columns of its own tenant. Idempotent DDL only.

SET LOCAL lock_timeout = '5s';
SET LOCAL statement_timeout = '5min';

-- Helpers for CHECK constraints and the resolver functions (0006).
CREATE SCHEMA IF NOT EXISTS tenancy;
GRANT USAGE ON SCHEMA tenancy TO pos_app;

-- Every demo namespace matches ^demo:[a-z0-9-]{1,40}$ (S03-DR-019).
CREATE OR REPLACE FUNCTION tenancy.valid_demo_namespaces(names text[]) RETURNS boolean
LANGUAGE sql IMMUTABLE STRICT SECURITY INVOKER SET search_path = pg_catalog AS $$
  SELECT coalesce(bool_and(n ~ '^demo:[a-z0-9-]{1,40}$'), true) FROM unnest(names) AS n
$$;

-- ---------------------------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.tenants (
  id text NOT NULL CONSTRAINT tenants_id_ck CHECK (id ~ '^tnt_[0-7][0-9A-HJKMNP-TV-Z]{25}$'),
  cloud_id text NOT NULL
    CONSTRAINT tenants_cloud_id_ck CHECK (cloud_id ~ '^[A-Za-z0-9][A-Za-z0-9-]{0,63}$'),
  environment text NOT NULL
    CONSTRAINT tenants_environment_ck CHECK (environment IN ('development', 'staging', 'production')),
  status text NOT NULL DEFAULT 'PROVISIONING'
    CONSTRAINT tenants_status_ck CHECK (status IN (
      'PROVISIONING', 'ACTIVE', 'SUSPENDED', 'UNINSTALLED', 'PENDING_DELETION', 'DELETED')),
  -- A message key, never free text.
  status_reason text CONSTRAINT tenants_status_reason_ck CHECK (status_reason ~ '^pos\.[A-Za-z0-9.]{1,195}$'),
  provisioned_via text NOT NULL
    CONSTRAINT tenants_provisioned_via_ck CHECK (provisioned_via IN ('LIFECYCLE_EVENT', 'FIRST_INVOCATION')),
  site_url text CONSTRAINT tenants_site_url_ck CHECK (site_url ~ '^https://' AND length(site_url) <= 2048),
  -- References authorization_policy_versions (added with the IAM migrations, T03-005).
  current_policy_version_id text
    CONSTRAINT tenants_policy_version_ck CHECK (current_policy_version_id ~ '^apv_[0-7][0-9A-HJKMNP-TV-Z]{25}$'),
  current_policy_version_no bigint NOT NULL DEFAULT 0
    CONSTRAINT tenants_policy_version_no_ck CHECK (current_policy_version_no >= 0),
  template_version integer NOT NULL DEFAULT 1 CONSTRAINT tenants_template_version_ck CHECK (template_version >= 1),
  applied_upgrade_steps text[] NOT NULL DEFAULT '{}'
    CONSTRAINT tenants_upgrade_steps_ck CHECK (cardinality(applied_upgrade_steps) <= 1000),
  data_region text NOT NULL CONSTRAINT tenants_data_region_ck CHECK (data_region ~ '^[a-z0-9]+:[a-z0-9-]{1,48}$'),
  uninstalled_at timestamptz,
  deletion_requested_at timestamptz,
  deletion_requested_by text CONSTRAINT tenants_deletion_by_ck CHECK (length(deletion_requested_by) BETWEEN 1 AND 160),
  deletion_scheduled_for timestamptz,
  deleted_at timestamptz,
  superseded_by_tenant_id text
    CONSTRAINT tenants_superseded_ck CHECK (superseded_by_tenant_id ~ '^tnt_[0-7][0-9A-HJKMNP-TV-Z]{25}$'),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  revision bigint NOT NULL DEFAULT 1 CONSTRAINT tenants_revision_ck CHECK (revision >= 1),
  CONSTRAINT tenants_pkey PRIMARY KEY (id),
  CONSTRAINT tenants_deleted_ck CHECK ((status = 'DELETED') = (deleted_at IS NOT NULL))
);

-- One live tenant per (cloud_id, environment); tombstones keep their key (S03-DR-001, -008).
CREATE UNIQUE INDEX IF NOT EXISTS tenants_identity_key
  ON public.tenants (cloud_id, environment) WHERE status <> 'DELETED';
CREATE INDEX IF NOT EXISTS tenants_status_idx ON public.tenants (status);

-- ---------------------------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.tenant_installations (
  id text NOT NULL CONSTRAINT tenant_installations_id_ck CHECK (id ~ '^ins_[0-7][0-9A-HJKMNP-TV-Z]{25}$'),
  tenant_id text NOT NULL CONSTRAINT tenant_installations_tenant_fk REFERENCES public.tenants (id),
  -- Forge installation ID and context ARI [VERIFY: SPK-01].
  installation_id text NOT NULL
    CONSTRAINT tenant_installations_installation_ck CHECK (installation_id ~ '^[A-Za-z0-9][A-Za-z0-9:/._-]{0,255}$'),
  installation_context text NOT NULL
    CONSTRAINT tenant_installations_context_ck CHECK (
      installation_context ~ '^ari:cloud:[A-Za-z0-9:/._-]+$' AND length(installation_context) <= 512),
  product text NOT NULL
    CONSTRAINT tenant_installations_product_ck CHECK (product IN ('JIRA', 'CONFLUENCE', 'JSM', 'OTHER')),
  app_id text NOT NULL CONSTRAINT tenant_installations_app_id_ck CHECK (length(app_id) BETWEEN 1 AND 256),
  environment_id text NOT NULL
    CONSTRAINT tenant_installations_environment_id_ck CHECK (length(environment_id) BETWEEN 1 AND 256),
  environment_type text NOT NULL
    CONSTRAINT tenant_installations_environment_ck CHECK (environment_type IN ('development', 'staging', 'production')),
  app_version text
    CONSTRAINT tenant_installations_app_version_ck CHECK (app_version ~ '^\d{1,9}\.\d{1,9}\.\d{1,9}([-+][0-9A-Za-z.+-]{1,64})?$'),
  status text NOT NULL DEFAULT 'ACTIVE'
    CONSTRAINT tenant_installations_status_ck CHECK (status IN ('ACTIVE', 'UNINSTALLED')),
  provisioned_via text NOT NULL
    CONSTRAINT tenant_installations_provisioned_via_ck CHECK (provisioned_via IN ('LIFECYCLE_EVENT', 'FIRST_INVOCATION')),
  installed_at timestamptz,
  last_upgraded_at timestamptz,
  uninstalled_at timestamptz,
  -- Throttled to one write per 5 minutes (S03-DR-010).
  last_seen_at timestamptz,
  uninstall_detected_by text
    CONSTRAINT tenant_installations_detected_by_ck CHECK (uninstall_detected_by IN ('LIFECYCLE_EVENT', 'GATEWAY_REVOCATION', 'OPERATOR')),
  api_base_url text
    CONSTRAINT tenant_installations_api_base_url_ck CHECK (api_base_url ~ '^https://' AND length(api_base_url) <= 2048),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  revision bigint NOT NULL DEFAULT 1 CONSTRAINT tenant_installations_revision_ck CHECK (revision >= 1),
  CONSTRAINT tenant_installations_pkey PRIMARY KEY (id),
  CONSTRAINT tenant_installations_identity_key UNIQUE (installation_id, installation_context),
  -- Target of composite foreign keys (S03-DR-012).
  CONSTRAINT tenant_installations_tenant_key UNIQUE (tenant_id, id),
  CONSTRAINT tenant_installations_uninstalled_ck CHECK (
    (status = 'UNINSTALLED') = (uninstalled_at IS NOT NULL AND uninstall_detected_by IS NOT NULL))
);

CREATE INDEX IF NOT EXISTS tenant_installations_status_idx
  ON public.tenant_installations (tenant_id, status);

-- ---------------------------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.tenant_settings (
  tenant_id text NOT NULL CONSTRAINT tenant_settings_tenant_fk REFERENCES public.tenants (id),
  -- Empty until named; otherwise trimmed, 1–120 characters, no control characters (S03-DR-013).
  org_name text NOT NULL DEFAULT ''
    CONSTRAINT tenant_settings_org_name_ck CHECK (
      char_length(org_name) <= 120 AND org_name = btrim(org_name) AND org_name !~ '[[:cntrl:]]'),
  -- IANA validity is checked by the command; the database bounds the shape.
  timezone text NOT NULL DEFAULT 'UTC'
    CONSTRAINT tenant_settings_timezone_ck CHECK (timezone ~ '^(UTC|[A-Z][A-Za-z0-9_+-]*(/[A-Z0-9][A-Za-z0-9_+-]*){0,2})$'),
  default_language text NOT NULL DEFAULT 'en'
    CONSTRAINT tenant_settings_language_ck CHECK (default_language IN ('en')),
  date_format text NOT NULL DEFAULT 'ISO_8601'
    CONSTRAINT tenant_settings_date_format_ck CHECK (date_format IN ('ISO_8601', 'DMY', 'MDY', 'LOCALE_DEFAULT')),
  time_format text NOT NULL DEFAULT 'H24'
    CONSTRAINT tenant_settings_time_format_ck CHECK (time_format IN ('H24', 'H12')),
  week_start smallint NOT NULL DEFAULT 1 CONSTRAINT tenant_settings_week_start_ck CHECK (week_start BETWEEN 1 AND 7),
  -- R2 (S03-DR-017).
  operational_calendar jsonb
    CONSTRAINT tenant_settings_calendar_ck CHECK (jsonb_typeof(operational_calendar) = 'object'),
  -- Set at provisioning from the environment (S03-DR-019).
  demo_data_enabled boolean NOT NULL,
  demo_namespaces_allowed text[] NOT NULL DEFAULT '{}'
    CONSTRAINT tenant_settings_demo_namespaces_ck CHECK (
      cardinality(demo_namespaces_allowed) <= 10
      AND tenancy.valid_demo_namespaces(demo_namespaces_allowed)),
  ai_assistance_enabled boolean NOT NULL DEFAULT false,
  app_context_grants jsonb NOT NULL DEFAULT '[]'
    CONSTRAINT tenant_settings_grants_ck CHECK (
      jsonb_typeof(app_context_grants) = 'array' AND jsonb_array_length(app_context_grants) <= 100),
  -- Whitelisted keys only (S03-DR-018).
  environment_overrides jsonb NOT NULL DEFAULT '{}'
    CONSTRAINT tenant_settings_overrides_ck CHECK (
      jsonb_typeof(environment_overrides) = 'object'
      AND environment_overrides - ARRAY[
        'notificationsEnabled', 'jiraIssueCreationEnabled', 'externalAdaptersEnabled', 'bannerText'
      ] = '{}'::jsonb),
  publication_policy jsonb NOT NULL
    DEFAULT '{"requireIndependentReview": true, "minIndependentApprovals": 1}'
    CONSTRAINT tenant_settings_publication_ck CHECK (jsonb_typeof(publication_policy) = 'object'),
  uninstall_grace_days integer NOT NULL DEFAULT 30
    CONSTRAINT tenant_settings_grace_ck CHECK (uninstall_grace_days BETWEEN 7 AND 365),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  revision bigint NOT NULL DEFAULT 1 CONSTRAINT tenant_settings_revision_ck CHECK (revision >= 1),
  CONSTRAINT tenant_settings_pkey PRIMARY KEY (tenant_id)
);

-- ---------------------------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.tenant_users (
  tenant_id text NOT NULL CONSTRAINT tenant_users_tenant_fk REFERENCES public.tenants (id),
  account_id text NOT NULL
    CONSTRAINT tenant_users_account_ck CHECK (account_id ~ '^[A-Za-z0-9][A-Za-z0-9:_-]{0,127}$'),
  account_type text NOT NULL DEFAULT 'unknown'
    CONSTRAINT tenant_users_account_type_ck CHECK (account_type IN ('atlassian', 'customer', 'app', 'unknown')),
  status text NOT NULL DEFAULT 'ACTIVE'
    CONSTRAINT tenant_users_status_ck CHECK (status IN ('ACTIVE', 'INACTIVE', 'UNKNOWN')),
  -- CONFIDENTIAL; presentation only (S03 design §3.4).
  display_name_cache text CONSTRAINT tenant_users_display_name_ck CHECK (char_length(display_name_cache) <= 256),
  group_memberships jsonb
    CONSTRAINT tenant_users_groups_ck CHECK (jsonb_typeof(group_memberships) = 'object'),
  first_seen_at timestamptz NOT NULL DEFAULT now(),
  last_seen_at timestamptz,
  status_checked_at timestamptz,
  deactivated_at timestamptz,
  anonymized_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  revision bigint NOT NULL DEFAULT 1 CONSTRAINT tenant_users_revision_ck CHECK (revision >= 1),
  CONSTRAINT tenant_users_pkey PRIMARY KEY (tenant_id, account_id)
);

CREATE INDEX IF NOT EXISTS tenant_users_status_idx ON public.tenant_users (tenant_id, status);

-- ---------------------------------------------------------------------------------------------
-- Row level security. tenants is isolated by its own id (S03-DR-011).
ALTER TABLE public.tenants ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.tenants FORCE ROW LEVEL SECURITY;
SELECT kernel.ensure_policy('public.tenants', 'tenant_isolation', 'pos_app, pos_analytics_ro',
  'id = current_setting(''app.tenant_id'', true)', 'id = current_setting(''app.tenant_id'', true)');
SELECT kernel.apply_tenant_rls('public.tenant_installations');
SELECT kernel.apply_tenant_rls('public.tenant_settings');
SELECT kernel.apply_tenant_rls('public.tenant_users');

-- Grants (class M). Identity columns are never updated: UPDATE is granted per column.
REVOKE ALL ON public.tenants, public.tenant_installations, public.tenant_settings,
  public.tenant_users FROM pos_app;
GRANT SELECT ON public.tenants TO pos_app;
GRANT UPDATE (status, status_reason, site_url, current_policy_version_id,
  current_policy_version_no, template_version, applied_upgrade_steps, uninstalled_at,
  deletion_requested_at, deletion_requested_by, deletion_scheduled_for, deleted_at,
  superseded_by_tenant_id, updated_at, revision) ON public.tenants TO pos_app;
GRANT SELECT ON public.tenant_installations TO pos_app;
GRANT UPDATE (app_version, status, installed_at, last_upgraded_at, uninstalled_at, last_seen_at,
  uninstall_detected_by, api_base_url, updated_at, revision)
  ON public.tenant_installations TO pos_app;
GRANT SELECT, INSERT ON public.tenant_settings TO pos_app;
GRANT UPDATE (org_name, timezone, default_language, date_format, time_format, week_start,
  operational_calendar, demo_data_enabled, demo_namespaces_allowed, ai_assistance_enabled,
  app_context_grants, environment_overrides, publication_policy, uninstall_grace_days,
  updated_at, revision) ON public.tenant_settings TO pos_app;
GRANT SELECT, INSERT ON public.tenant_users TO pos_app;
GRANT UPDATE (account_type, status, display_name_cache, group_memberships, last_seen_at,
  status_checked_at, deactivated_at, anonymized_at, updated_at, revision)
  ON public.tenant_users TO pos_app;

SELECT kernel.set_mutability('public.tenants', 'M');
SELECT kernel.set_mutability('public.tenant_installations', 'M');
SELECT kernel.set_mutability('public.tenant_settings', 'M');
SELECT kernel.set_mutability('public.tenant_users', 'M');
