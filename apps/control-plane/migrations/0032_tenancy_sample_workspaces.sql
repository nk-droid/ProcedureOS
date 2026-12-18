-- 0032_tenancy_sample_workspaces
-- Sample workspaces (judge path A1/A2, plans/specs/00-program/judge-path-and-ai-drafter.md §3):
-- each live tenant may own one sample tenant, a separate tenant under the same RLS, filled with
-- synthetic data and acted in by fixed sample personas. The live tenant records its current sample
-- tenant; a reset provisions a fresh one and repoints, the old one is suspended (pos_app has no
-- DELETE). Audit rows written in a sample tenant name the real account operating the persona
-- (operator_ref), and rows that default their data origin take SYNTHETIC there. Idempotent DDL only.

SET LOCAL lock_timeout = '5s';
SET LOCAL statement_timeout = '5min';

-- ---------------------------------------------------------------------------------------------
-- A tenant is LIVE (an Atlassian site) or SAMPLE (owned by one live tenant).
ALTER TABLE public.tenants ADD COLUMN IF NOT EXISTS kind text NOT NULL DEFAULT 'LIVE';
ALTER TABLE public.tenants ADD COLUMN IF NOT EXISTS sample_of_tenant_id text;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'tenants_kind_ck') THEN
    ALTER TABLE public.tenants ADD CONSTRAINT tenants_kind_ck CHECK (kind IN ('LIVE', 'SAMPLE'));
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'tenants_sample_of_fk') THEN
    ALTER TABLE public.tenants ADD CONSTRAINT tenants_sample_of_fk
      FOREIGN KEY (sample_of_tenant_id) REFERENCES public.tenants (id);
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'tenants_sample_of_ck') THEN
    ALTER TABLE public.tenants ADD CONSTRAINT tenants_sample_of_ck
      CHECK ((kind = 'SAMPLE') = (sample_of_tenant_id IS NOT NULL));
  END IF;
END
$$;

ALTER TABLE public.tenants DROP CONSTRAINT IF EXISTS tenants_provisioned_via_ck;
ALTER TABLE public.tenants ADD CONSTRAINT tenants_provisioned_via_ck
  CHECK (provisioned_via IN ('LIFECYCLE_EVENT', 'FIRST_INVOCATION', 'SAMPLE_WORKSPACE'));

CREATE INDEX IF NOT EXISTS tenants_sample_of_idx ON public.tenants (sample_of_tenant_id)
  WHERE sample_of_tenant_id IS NOT NULL;

-- The resolver reads a live tenant's region and inserts its sample tenants.
GRANT SELECT (data_region, kind, sample_of_tenant_id) ON public.tenants TO pos_tenant_resolver;
GRANT INSERT (kind, sample_of_tenant_id) ON public.tenants TO pos_tenant_resolver;

SET LOCAL ROLE pos_tenant_resolver;

-- Creates a SAMPLE tenant owned by the bound tenant, which must be an ACTIVE live tenant. The
-- synthetic cloud ID keeps the sample out of the (cloud_id, environment) identity of real sites.
CREATE OR REPLACE FUNCTION tenancy.provision_sample_tenant(p_tenant_id text, p_cloud_id text)
RETURNS text
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
DECLARE
  v_live_id text := current_setting('app.tenant_id', true);
  v_environment text;
  v_region text;
BEGIN
  IF p_cloud_id !~ '^sample-[0-9a-z]{26}$' THEN
    RAISE EXCEPTION USING ERRCODE = 'P0001', MESSAGE = 'POS_SAMPLE_CLOUD_ID_INVALID';
  END IF;
  SELECT t.environment, t.data_region INTO v_environment, v_region
    FROM public.tenants t
   WHERE t.id = v_live_id AND t.kind = 'LIVE' AND t.status = 'ACTIVE';
  IF v_environment IS NULL THEN
    RAISE EXCEPTION USING ERRCODE = 'P0001', MESSAGE = 'POS_SAMPLE_OWNER_NOT_LIVE';
  END IF;
  INSERT INTO public.tenants (id, cloud_id, environment, provisioned_via, data_region, kind,
    sample_of_tenant_id)
  VALUES (p_tenant_id, p_cloud_id, v_environment, 'SAMPLE_WORKSPACE', v_region, 'SAMPLE',
    v_live_id);
  RETURN p_tenant_id;
END
$$;

-- The data origin a row of the bound tenant takes when its writer leaves it out: SYNTHETIC in a
-- sample tenant, else LIVE. Callable by every role that inserts tenant rows; it reveals only the
-- kind of the tenant already bound.
CREATE OR REPLACE FUNCTION tenancy.current_data_origin() RETURNS text
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
  SELECT CASE WHEN EXISTS (
    SELECT 1 FROM public.tenants t
     WHERE t.id = current_setting('app.tenant_id', true) AND t.kind = 'SAMPLE'
  ) THEN 'SYNTHETIC' ELSE 'LIVE' END
$$;

REVOKE ALL ON FUNCTION tenancy.provision_sample_tenant(text, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION tenancy.provision_sample_tenant(text, text) TO pos_app;

RESET ROLE;

-- Columns that default their data origin follow the bound tenant.
DO $$
DECLARE
  t text;
BEGIN
  FOREACH t IN ARRAY ARRAY[
    'public.integration_connections', 'public.integration_jobs', 'public.execution_issue_links',
    'public.subject_mappings', 'public.procedures', 'public.procedure_drafts',
    'public.procedure_versions', 'public.context_objects', 'public.context_snapshots',
    'public.context_edges', 'public.context_refresh_jobs', 'public.graph_query_registry',
    'public.compilation_results', 'public.evidence_contracts', 'public.evidence_records',
    'public.evidence_assessments'
  ] LOOP
    EXECUTE format('ALTER TABLE %s ALTER COLUMN data_origin SET DEFAULT tenancy.current_data_origin()', t);
  END LOOP;
END
$$;

-- ---------------------------------------------------------------------------------------------
-- The live tenant's pointer to its current sample tenant. Class M, no DELETE: a reset repoints.
CREATE TABLE IF NOT EXISTS public.sample_workspaces (
  tenant_id text NOT NULL CONSTRAINT sample_workspaces_tenant_fk REFERENCES public.tenants (id),
  sample_tenant_id text NOT NULL
    CONSTRAINT sample_workspaces_sample_fk REFERENCES public.tenants (id),
  status text NOT NULL
    CONSTRAINT sample_workspaces_status_ck CHECK (status IN ('LOADING', 'READY', 'FAILED')),
  -- accountId of the person who last loaded or reset it (personal data).
  loaded_by text NOT NULL
    CONSTRAINT sample_workspaces_loaded_by_ck CHECK (char_length(loaded_by) BETWEEN 1 AND 128),
  loaded_at timestamptz,
  -- Earlier sample tenants of this live tenant, suspended, newest last.
  retired_tenant_ids text[] NOT NULL DEFAULT '{}'
    CONSTRAINT sample_workspaces_retired_ck CHECK (cardinality(retired_tenant_ids) <= 1000),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  revision bigint NOT NULL DEFAULT 1 CONSTRAINT sample_workspaces_revision_ck CHECK (revision >= 1),
  CONSTRAINT sample_workspaces_pkey PRIMARY KEY (tenant_id),
  CONSTRAINT sample_workspaces_sample_key UNIQUE (sample_tenant_id),
  CONSTRAINT sample_workspaces_loaded_ck CHECK ((status = 'READY') = (loaded_at IS NOT NULL))
);

SELECT kernel.apply_tenant_rls('public.sample_workspaces');
SELECT kernel.apply_mutable('public.sample_workspaces');

-- ---------------------------------------------------------------------------------------------
-- The sample tenant's own state: which page version its fixture SOP serves, the loaded records
-- the tour refers to, and the audit position the tour counts from. Class M, no DELETE.
CREATE TABLE IF NOT EXISTS public.sample_workspace_state (
  tenant_id text NOT NULL CONSTRAINT sample_workspace_state_tenant_fk REFERENCES public.tenants (id),
  sop_page_version integer NOT NULL DEFAULT 1
    CONSTRAINT sample_workspace_state_page_version_ck CHECK (sop_page_version IN (1, 2)),
  source_id text CONSTRAINT sample_workspace_state_source_ck CHECK (char_length(source_id) <= 64),
  procedure_id text CONSTRAINT sample_workspace_state_procedure_ck CHECK (char_length(procedure_id) <= 64),
  broken_draft_id text
    CONSTRAINT sample_workspace_state_broken_draft_ck CHECK (char_length(broken_draft_id) <= 64),
  -- Audit rows with a higher seq were written after loading finished.
  tour_from_seq bigint CONSTRAINT sample_workspace_state_tour_seq_ck CHECK (tour_from_seq >= 0),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  revision bigint NOT NULL DEFAULT 1
    CONSTRAINT sample_workspace_state_revision_ck CHECK (revision >= 1),
  CONSTRAINT sample_workspace_state_pkey PRIMARY KEY (tenant_id)
);

SELECT kernel.apply_tenant_rls('public.sample_workspace_state');
SELECT kernel.apply_mutable('public.sample_workspace_state');

-- ---------------------------------------------------------------------------------------------
-- The real account operating a sample persona; null outside sample tenants. Hashed only when set,
-- so rows written before it keep verifying.
ALTER TABLE kernel.audit_events ADD COLUMN IF NOT EXISTS operator_ref text;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'audit_operator_ref_ck') THEN
    ALTER TABLE kernel.audit_events ADD CONSTRAINT audit_operator_ref_ck
      CHECK (char_length(operator_ref) BETWEEN 1 AND 128);
  END IF;
END
$$;
