-- 0007_iam_core
-- Roles, role mappings, role members, SoD policies and delegations (S03 design §3.5–3.9;
-- S03-DR-012/033). References between these tables are composite (tenant_id, id), so a row cannot
-- point at another tenant's role or mapping. Revoked members and delegations are kept as history;
-- pos_app never deletes. Permission keys are checked against the catalog by the commands; the
-- database bounds their shape. Idempotent DDL only.

SET LOCAL lock_timeout = '5s';
SET LOCAL statement_timeout = '5min';

CREATE SCHEMA IF NOT EXISTS iam;
GRANT USAGE ON SCHEMA iam TO pos_app;

-- A catalog-shaped permission key, e.g. 'procedure.publish' or 'scope.resolve.override'.
CREATE OR REPLACE FUNCTION iam.valid_permission_keys(keys text[]) RETURNS boolean
LANGUAGE sql IMMUTABLE STRICT SECURITY INVOKER SET search_path = pg_catalog AS $$
  SELECT coalesce(bool_and(k ~ '^[a-z][a-z_]*(\.[a-z][a-z_]*){1,3}$' AND length(k) <= 64), true)
    FROM unnest(keys) AS k
$$;

-- roles.permissions: 1–50 grants of the form {"key": <permission key>, "constraint": <constraint>}.
CREATE OR REPLACE FUNCTION iam.valid_permission_grants(grants jsonb) RETURNS boolean
LANGUAGE sql IMMUTABLE STRICT SECURITY INVOKER SET search_path = pg_catalog AS $$
  SELECT CASE
    WHEN jsonb_typeof(grants) <> 'array' THEN false
    WHEN jsonb_array_length(grants) NOT BETWEEN 1 AND 50 THEN false
    ELSE NOT EXISTS (
      SELECT 1 FROM jsonb_array_elements(grants) AS g
       WHERE CASE
         WHEN jsonb_typeof(g) <> 'object' THEN true
         WHEN g - ARRAY['key', 'constraint'] <> '{}'::jsonb THEN true
         WHEN jsonb_typeof(g -> 'key') IS DISTINCT FROM 'string' THEN true
         WHEN NOT iam.valid_permission_keys(ARRAY[g ->> 'key']) THEN true
         ELSE (g ->> 'constraint') IS NULL
           OR (g ->> 'constraint') NOT IN ('ANY', 'OWNED', 'PARTICIPATING', 'ASSIGNED', 'SELF')
       END)
  END
$$;

-- delegations.resource_scope: {"kind":"TENANT"} | {"kind":"PROCEDURE"|"EXECUTION","ids":[1–50]}
-- | {"kind":"ROLE_MAPPING","keys":[1–20]} (S03 design §3.9).
CREATE OR REPLACE FUNCTION iam.valid_delegation_scope(scope jsonb) RETURNS boolean
LANGUAGE sql IMMUTABLE STRICT SECURITY INVOKER SET search_path = pg_catalog AS $$
  SELECT CASE
    WHEN jsonb_typeof(scope) <> 'object' THEN false
    WHEN scope ->> 'kind' = 'TENANT' THEN scope = '{"kind": "TENANT"}'::jsonb
    WHEN scope ->> 'kind' IN ('PROCEDURE', 'EXECUTION') THEN
      scope - ARRAY['kind', 'ids'] = '{}'::jsonb
      AND jsonb_typeof(scope -> 'ids') IS NOT DISTINCT FROM 'array'
      AND jsonb_array_length(scope -> 'ids') BETWEEN 1 AND 50
    WHEN scope ->> 'kind' = 'ROLE_MAPPING' THEN
      scope - ARRAY['kind', 'keys'] = '{}'::jsonb
      AND jsonb_typeof(scope -> 'keys') IS NOT DISTINCT FROM 'array'
      AND jsonb_array_length(scope -> 'keys') BETWEEN 1 AND 20
    ELSE false
  END
$$;

-- ---------------------------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.roles (
  id text NOT NULL CONSTRAINT roles_id_ck CHECK (id ~ '^rol_[0-7][0-9A-HJKMNP-TV-Z]{25}$'),
  tenant_id text NOT NULL CONSTRAINT roles_tenant_fk REFERENCES public.tenants (id),
  key text NOT NULL CONSTRAINT roles_key_ck CHECK (key ~ '^[A-Z][A-Z0-9_]{2,47}$'),
  name text NOT NULL CONSTRAINT roles_name_ck CHECK (char_length(name) BETWEEN 1 AND 80),
  description text NOT NULL DEFAULT ''
    CONSTRAINT roles_description_ck CHECK (char_length(description) <= 500),
  kind text NOT NULL CONSTRAINT roles_kind_ck CHECK (kind IN ('TEMPLATE', 'CUSTOM')),
  template_version integer CONSTRAINT roles_template_version_ck CHECK (template_version >= 1),
  permissions jsonb NOT NULL
    CONSTRAINT roles_permissions_ck CHECK (iam.valid_permission_grants(permissions)),
  status text NOT NULL DEFAULT 'ACTIVE' CONSTRAINT roles_status_ck CHECK (status IN ('ACTIVE', 'ARCHIVED')),
  namespace text CONSTRAINT roles_namespace_ck CHECK (namespace ~ '^demo:[a-z0-9-]{1,40}$'),
  created_by text NOT NULL
    CONSTRAINT roles_created_by_ck CHECK (created_by ~ '^(user|agent|app|job):' AND length(created_by) <= 400),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  revision bigint NOT NULL DEFAULT 1 CONSTRAINT roles_revision_ck CHECK (revision >= 1),
  CONSTRAINT roles_pkey PRIMARY KEY (id),
  CONSTRAINT roles_key_key UNIQUE (tenant_id, key),
  CONSTRAINT roles_tenant_key UNIQUE (tenant_id, id),
  -- Template roles carry an S00 template key and version; custom roles carry neither version
  -- nor, by the unique key above, a seeded template's key.
  CONSTRAINT roles_template_ck CHECK (
    CASE kind
      WHEN 'TEMPLATE' THEN template_version IS NOT NULL AND key IN ('ORG_ADMIN', 'INTEGRATION_ADMIN',
        'PROCEDURE_OWNER', 'PROCEDURE_AUTHOR', 'PROCEDURE_REVIEWER', 'PUBLISHER_CONTROL_OWNER',
        'OPERATIONS_MANAGER', 'PARTICIPANT', 'APPROVER', 'AUDITOR', 'PROCESS_ANALYST')
      ELSE template_version IS NULL
    END)
);

-- ---------------------------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.role_mappings (
  id text NOT NULL CONSTRAINT role_mappings_id_ck CHECK (id ~ '^rmp_[0-7][0-9A-HJKMNP-TV-Z]{25}$'),
  tenant_id text NOT NULL CONSTRAINT role_mappings_tenant_fk REFERENCES public.tenants (id),
  key text NOT NULL CONSTRAINT role_mappings_key_ck CHECK (key ~ '^[a-z][a-z0-9-]{1,63}$'),
  name text NOT NULL CONSTRAINT role_mappings_name_ck CHECK (char_length(name) BETWEEN 1 AND 80),
  description text NOT NULL DEFAULT ''
    CONSTRAINT role_mappings_description_ck CHECK (char_length(description) <= 500),
  purpose text NOT NULL DEFAULT 'APPROVAL'
    CONSTRAINT role_mappings_purpose_ck CHECK (purpose IN ('APPROVAL', 'TASK', 'BOTH')),
  -- Set by the command from the purpose (S03 design §5.6).
  required_permissions text[] NOT NULL
    CONSTRAINT role_mappings_permissions_ck CHECK (
      cardinality(required_permissions) <= 50 AND iam.valid_permission_keys(required_permissions)),
  status text NOT NULL DEFAULT 'ACTIVE'
    CONSTRAINT role_mappings_status_ck CHECK (status IN ('ACTIVE', 'ARCHIVED')),
  namespace text CONSTRAINT role_mappings_namespace_ck CHECK (namespace ~ '^demo:[a-z0-9-]{1,40}$'),
  created_by text NOT NULL
    CONSTRAINT role_mappings_created_by_ck CHECK (created_by ~ '^(user|agent|app|job):' AND length(created_by) <= 400),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  revision bigint NOT NULL DEFAULT 1 CONSTRAINT role_mappings_revision_ck CHECK (revision >= 1),
  CONSTRAINT role_mappings_pkey PRIMARY KEY (id),
  CONSTRAINT role_mappings_key_key UNIQUE (tenant_id, key),
  CONSTRAINT role_mappings_tenant_key UNIQUE (tenant_id, id)
);

-- ---------------------------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.role_members (
  id text NOT NULL CONSTRAINT role_members_id_ck CHECK (id ~ '^rmb_[0-7][0-9A-HJKMNP-TV-Z]{25}$'),
  tenant_id text NOT NULL CONSTRAINT role_members_tenant_fk REFERENCES public.tenants (id),
  role_id text,
  role_mapping_id text,
  principal_type text NOT NULL CONSTRAINT role_members_principal_type_ck CHECK (principal_type IN ('USER', 'GROUP')),
  -- Atlassian account ID or group ID.
  principal_id text NOT NULL
    CONSTRAINT role_members_principal_id_ck CHECK (principal_id ~ '^[A-Za-z0-9][A-Za-z0-9:_-]{0,127}$'),
  -- CONFIDENTIAL; presentation only.
  principal_display_cache text
    CONSTRAINT role_members_display_ck CHECK (char_length(principal_display_cache) <= 256),
  scope_kind text NOT NULL DEFAULT 'TENANT'
    CONSTRAINT role_members_scope_kind_ck CHECK (scope_kind IN ('TENANT', 'PROCEDURE', 'ORG_UNIT')),
  scope_id text,
  -- A group member may decide for a role mapping on the group's behalf (S03 design §5.4).
  member_decision_grant boolean NOT NULL DEFAULT false,
  valid_from timestamptz NOT NULL DEFAULT now(),
  valid_until timestamptz,
  status text NOT NULL DEFAULT 'ACTIVE' CONSTRAINT role_members_status_ck CHECK (status IN ('ACTIVE', 'REVOKED')),
  granted_by text NOT NULL
    CONSTRAINT role_members_granted_by_ck CHECK (granted_by ~ '^(user|agent|app|job):' AND length(granted_by) <= 400),
  granted_at timestamptz NOT NULL,
  revoked_by text
    CONSTRAINT role_members_revoked_by_ck CHECK (revoked_by ~ '^(user|agent|app|job):' AND length(revoked_by) <= 400),
  revoked_at timestamptz,
  revocation_reason text CONSTRAINT role_members_reason_ck CHECK (char_length(revocation_reason) BETWEEN 1 AND 500),
  namespace text CONSTRAINT role_members_namespace_ck CHECK (namespace ~ '^demo:[a-z0-9-]{1,40}$'),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  revision bigint NOT NULL DEFAULT 1 CONSTRAINT role_members_revision_ck CHECK (revision >= 1),
  CONSTRAINT role_members_pkey PRIMARY KEY (id),
  CONSTRAINT role_members_role_fk FOREIGN KEY (tenant_id, role_id)
    REFERENCES public.roles (tenant_id, id),
  CONSTRAINT role_members_mapping_fk FOREIGN KEY (tenant_id, role_mapping_id)
    REFERENCES public.role_mappings (tenant_id, id),
  CONSTRAINT role_members_target_ck CHECK (num_nonnulls(role_id, role_mapping_id) = 1),
  CONSTRAINT role_members_scope_ck CHECK (
    CASE scope_kind
      WHEN 'TENANT' THEN scope_id IS NULL
      WHEN 'PROCEDURE' THEN coalesce(scope_id, '') ~ '^prc_[0-7][0-9A-HJKMNP-TV-Z]{25}$'
      ELSE coalesce(scope_id, '') ~ '^org_[0-7][0-9A-HJKMNP-TV-Z]{25}$'
    END),
  CONSTRAINT role_members_decision_grant_ck CHECK (
    NOT member_decision_grant OR (principal_type = 'GROUP' AND role_mapping_id IS NOT NULL)),
  CONSTRAINT role_members_validity_ck CHECK (valid_until > valid_from),
  CONSTRAINT role_members_revoked_ck CHECK (
    (status = 'REVOKED') = (revoked_at IS NOT NULL AND revoked_by IS NOT NULL))
);

-- One active membership per target, principal and scope.
CREATE UNIQUE INDEX IF NOT EXISTS role_members_active_key
  ON public.role_members (tenant_id, coalesce(role_id, role_mapping_id), principal_type,
    principal_id, scope_kind, coalesce(scope_id, ''))
  WHERE status = 'ACTIVE';
CREATE INDEX IF NOT EXISTS role_members_principal_idx
  ON public.role_members (tenant_id, principal_type, principal_id) WHERE status = 'ACTIVE';
CREATE INDEX IF NOT EXISTS role_members_mapping_idx
  ON public.role_members (tenant_id, role_mapping_id) WHERE status = 'ACTIVE';
CREATE INDEX IF NOT EXISTS role_members_role_idx
  ON public.role_members (tenant_id, role_id) WHERE status = 'ACTIVE';

-- ---------------------------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.sod_policies (
  id text NOT NULL CONSTRAINT sod_policies_id_ck CHECK (id ~ '^sod_[0-7][0-9A-HJKMNP-TV-Z]{25}$'),
  tenant_id text NOT NULL CONSTRAINT sod_policies_tenant_fk REFERENCES public.tenants (id),
  rule_key text NOT NULL CONSTRAINT sod_policies_rule_key_ck CHECK (rule_key IN (
    'REQUESTER_SELF_APPROVAL', 'PERFORMER_SOLE_APPROVER', 'AUTHOR_SELF_PUBLISH',
    'GROUP_PROXY_WITHOUT_GRANT', 'DISTINCT_APPROVERS', 'WAIVER_SELF_DECISION',
    'MIGRATION_SELF_APPROVAL', 'CHANGE_DISPOSITION_SELF_REVIEW', 'ADMIN_SELF_GRANT_CONTROLLED',
    'DESTRUCTIVE_ACTION_SELF_CONFIRM')),
  scope_kind text NOT NULL DEFAULT 'TENANT'
    CONSTRAINT sod_policies_scope_kind_ck CHECK (scope_kind IN ('TENANT', 'PROCEDURE')),
  scope_id text,
  mode text NOT NULL DEFAULT 'ENFORCE' CONSTRAINT sod_policies_mode_ck CHECK (mode IN ('ENFORCE', 'DISABLED')),
  -- Tenant scope only; procedures cannot relax a locked rule.
  locked boolean NOT NULL DEFAULT false,
  parameters jsonb NOT NULL DEFAULT '{}'
    CONSTRAINT sod_policies_parameters_ck CHECK (jsonb_typeof(parameters) = 'object'),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  revision bigint NOT NULL DEFAULT 1 CONSTRAINT sod_policies_revision_ck CHECK (revision >= 1),
  CONSTRAINT sod_policies_pkey PRIMARY KEY (id),
  CONSTRAINT sod_policies_scope_ck CHECK (
    CASE scope_kind
      WHEN 'TENANT' THEN scope_id IS NULL
      ELSE coalesce(scope_id, '') ~ '^prc_[0-7][0-9A-HJKMNP-TV-Z]{25}$'
    END),
  CONSTRAINT sod_policies_locked_ck CHECK (NOT locked OR scope_kind = 'TENANT')
);

CREATE UNIQUE INDEX IF NOT EXISTS sod_policies_rule_key
  ON public.sod_policies (tenant_id, rule_key, scope_kind, coalesce(scope_id, ''));

-- ---------------------------------------------------------------------------------------------
-- R2 behavior; the table exists from R1 so policy snapshots have a stable shape.
CREATE TABLE IF NOT EXISTS public.delegations (
  id text NOT NULL CONSTRAINT delegations_id_ck CHECK (id ~ '^dlg_[0-7][0-9A-HJKMNP-TV-Z]{25}$'),
  tenant_id text NOT NULL CONSTRAINT delegations_tenant_fk REFERENCES public.tenants (id),
  delegator_account_id text NOT NULL
    CONSTRAINT delegations_delegator_ck CHECK (delegator_account_id ~ '^[A-Za-z0-9][A-Za-z0-9:_-]{0,127}$'),
  delegate_account_id text NOT NULL
    CONSTRAINT delegations_delegate_ck CHECK (delegate_account_id ~ '^[A-Za-z0-9][A-Za-z0-9:_-]{0,127}$'),
  -- Subset of DELEGABLE_PERMISSIONS, checked by the command.
  permissions text[] NOT NULL
    CONSTRAINT delegations_permissions_ck CHECK (
      cardinality(permissions) BETWEEN 1 AND 20 AND iam.valid_permission_keys(permissions)),
  resource_scope jsonb NOT NULL
    CONSTRAINT delegations_scope_ck CHECK (iam.valid_delegation_scope(resource_scope)),
  valid_from timestamptz NOT NULL,
  valid_until timestamptz NOT NULL,
  -- CONFIDENTIAL.
  reason text NOT NULL CONSTRAINT delegations_reason_ck CHECK (char_length(reason) BETWEEN 1 AND 500),
  -- SCHEDULED and EXPIRED are derived from the validity interval.
  status text NOT NULL DEFAULT 'ACTIVE' CONSTRAINT delegations_status_ck CHECK (status IN ('ACTIVE', 'REVOKED')),
  created_by text NOT NULL
    CONSTRAINT delegations_created_by_ck CHECK (created_by ~ '^(user|agent|app|job):' AND length(created_by) <= 400),
  revoked_by text
    CONSTRAINT delegations_revoked_by_ck CHECK (revoked_by ~ '^(user|agent|app|job):' AND length(revoked_by) <= 400),
  revoked_at timestamptz,
  revocation_reason text CONSTRAINT delegations_revocation_reason_ck CHECK (char_length(revocation_reason) BETWEEN 1 AND 500),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  revision bigint NOT NULL DEFAULT 1 CONSTRAINT delegations_revision_ck CHECK (revision >= 1),
  CONSTRAINT delegations_pkey PRIMARY KEY (id),
  CONSTRAINT delegations_tenant_key UNIQUE (tenant_id, id),
  CONSTRAINT delegations_self_ck CHECK (delegate_account_id <> delegator_account_id),
  -- At most 90 days, inclusive.
  CONSTRAINT delegations_validity_ck CHECK (
    valid_until > valid_from AND valid_until - valid_from <= interval '90 days'),
  CONSTRAINT delegations_revoked_ck CHECK (
    (status = 'REVOKED') = (revoked_at IS NOT NULL AND revoked_by IS NOT NULL))
);

CREATE INDEX IF NOT EXISTS delegations_delegate_idx
  ON public.delegations (tenant_id, delegate_account_id) WHERE status = 'ACTIVE';
CREATE INDEX IF NOT EXISTS delegations_delegator_idx
  ON public.delegations (tenant_id, delegator_account_id);
CREATE INDEX IF NOT EXISTS delegations_expiry_idx
  ON public.delegations (tenant_id, valid_until) WHERE status = 'ACTIVE';

-- ---------------------------------------------------------------------------------------------
SELECT kernel.apply_tenant_rls('public.roles');
SELECT kernel.apply_tenant_rls('public.role_mappings');
SELECT kernel.apply_tenant_rls('public.role_members');
SELECT kernel.apply_tenant_rls('public.sod_policies');
SELECT kernel.apply_tenant_rls('public.delegations');

-- Grants (class M, no DELETE). Identity, key and target columns are never updated: UPDATE is
-- granted per column.
REVOKE ALL ON public.roles, public.role_mappings, public.role_members, public.sod_policies,
  public.delegations FROM pos_app;
GRANT SELECT, INSERT ON public.roles, public.role_mappings, public.role_members,
  public.sod_policies, public.delegations TO pos_app;
GRANT UPDATE (name, description, template_version, permissions, status, updated_at, revision)
  ON public.roles TO pos_app;
GRANT UPDATE (name, description, purpose, required_permissions, status, updated_at, revision)
  ON public.role_mappings TO pos_app;
GRANT UPDATE (principal_display_cache, valid_until, status, revoked_by, revoked_at,
  revocation_reason, updated_at, revision) ON public.role_members TO pos_app;
GRANT UPDATE (mode, locked, parameters, updated_at, revision) ON public.sod_policies TO pos_app;
GRANT UPDATE (status, revoked_by, revoked_at, revocation_reason, updated_at, revision)
  ON public.delegations TO pos_app;

SELECT kernel.set_mutability('public.roles', 'M');
SELECT kernel.set_mutability('public.role_mappings', 'M');
SELECT kernel.set_mutability('public.role_members', 'M');
SELECT kernel.set_mutability('public.sod_policies', 'M');
SELECT kernel.set_mutability('public.delegations', 'M');
