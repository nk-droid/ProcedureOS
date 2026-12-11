-- 0011_integration_issue_links
-- Execution ↔ Jira issue links (S15 design §3.3, §7.3; INT-006). At most one non-UNLINKED link per
-- (run, issue, role): the partial unique index below is the arbiter that turns a duplicate insert
-- race into an idempotent replay. The Jira issue ID is the identity; keys and statuses are display
-- caches only, and no issue summary is stored (NFR-SEC-011). UNLINKED rows stay as history;
-- pos_app never deletes. Listed as 0152 in the S15 plan; numbered by landing order (S01-DR-061).
-- Idempotent DDL only.

SET LOCAL lock_timeout = '5s';
SET LOCAL statement_timeout = '5min';

CREATE TABLE IF NOT EXISTS public.execution_issue_links (
  id text NOT NULL
    CONSTRAINT execution_issue_links_id_ck CHECK (id ~ '^ilk_[0-7][0-9A-HJKMNP-TV-Z]{25}$'),
  tenant_id text NOT NULL
    CONSTRAINT execution_issue_links_tenant_fk REFERENCES public.tenants (id),
  -- Validated through the runtime service at link time; no cross-module foreign key.
  run_id text NOT NULL
    CONSTRAINT execution_issue_links_run_ck CHECK (run_id ~ '^run_[0-7][0-9A-HJKMNP-TV-Z]{25}$'),
  step_id text
    CONSTRAINT execution_issue_links_step_ck CHECK (step_id ~ '^stp_[0-7][0-9A-HJKMNP-TV-Z]{25}$'),
  obligation_key text CONSTRAINT execution_issue_links_obligation_ck CHECK (
    obligation_key ~ '^[a-z][a-zA-Z0-9]*([._:-][a-zA-Z0-9]+)*$' AND length(obligation_key) <= 128),
  -- IssueLinkRole (S15 design §15, P-15-04).
  link_role text NOT NULL CONSTRAINT execution_issue_links_role_ck CHECK (link_role IN (
    'ORIGIN_REQUEST', 'WORK_ITEM', 'RELATED', 'CAPA_CASE', 'JSM_REQUEST')),
  jira_issue_id text NOT NULL
    CONSTRAINT execution_issue_links_issue_ck CHECK (jira_issue_id ~ '^[0-9]{1,20}$'),
  jira_issue_key_cached text CONSTRAINT execution_issue_links_issue_key_ck
    CHECK (jira_issue_key_cached ~ '^[A-Z][A-Z0-9_]{0,99}-[0-9]{1,20}$'),
  jira_project_id text
    CONSTRAINT execution_issue_links_project_ck CHECK (jira_project_id ~ '^[0-9]{1,20}$'),
  jira_project_key_cached text CONSTRAINT execution_issue_links_project_key_ck
    CHECK (jira_project_key_cached ~ '^[A-Z][A-Z0-9_]{0,99}$'),
  -- IssueLinkState (P-15-04).
  link_state text NOT NULL DEFAULT 'ACTIVE' CONSTRAINT execution_issue_links_state_ck CHECK (link_state IN (
    'ACTIVE', 'ISSUE_DELETED', 'INACCESSIBLE_TO_APP', 'UNLINKED')),
  -- Display only: Jira "Done" is not completion (RUN-015).
  last_known_status_name text CONSTRAINT execution_issue_links_status_name_ck
    CHECK (char_length(last_known_status_name) BETWEEN 1 AND 255),
  last_known_status_category text CONSTRAINT execution_issue_links_status_category_ck
    CHECK (last_known_status_category IN ('TO_DO', 'IN_PROGRESS', 'DONE', 'UNKNOWN')),
  -- Jira `updated` of the last applied snapshot, for ordering events.
  source_updated_at timestamptz,
  last_synced_at timestamptz,
  consecutive_access_failures integer NOT NULL DEFAULT 0
    CONSTRAINT execution_issue_links_failures_ck CHECK (consecutive_access_failures >= 0),
  created_by_job_id text,
  backlink_job_id text,
  remote_link_global_id text,
  created_by text NOT NULL CONSTRAINT execution_issue_links_created_by_ck
    CHECK (created_by ~ '^(user|agent|app|job):' AND length(created_by) <= 400),
  unlinked_at timestamptz,
  unlinked_by text CONSTRAINT execution_issue_links_unlinked_by_ck
    CHECK (unlinked_by ~ '^(user|agent|app|job):' AND length(unlinked_by) <= 400),
  data_origin text NOT NULL DEFAULT 'LIVE' CONSTRAINT execution_issue_links_data_origin_ck
    CHECK (data_origin IN ('LIVE', 'SYNTHETIC', 'SANDBOX', 'RETROSPECTIVE')),
  namespace text CONSTRAINT execution_issue_links_namespace_ck CHECK (namespace ~ '^demo:[a-z0-9-]{1,40}$'),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  revision bigint NOT NULL DEFAULT 1 CONSTRAINT execution_issue_links_revision_ck CHECK (revision >= 1),
  CONSTRAINT execution_issue_links_pkey PRIMARY KEY (id),
  -- Jobs of the same tenant only (same module, S15 design §6.4).
  CONSTRAINT execution_issue_links_created_job_fk FOREIGN KEY (tenant_id, created_by_job_id)
    REFERENCES public.integration_jobs (tenant_id, id),
  CONSTRAINT execution_issue_links_backlink_job_fk FOREIGN KEY (tenant_id, backlink_job_id)
    REFERENCES public.integration_jobs (tenant_id, id),
  -- The Jira remote link globalId is derived from the tenant and run (S15 design §3.3).
  CONSTRAINT execution_issue_links_global_id_ck CHECK (
    remote_link_global_id = 'procedureos:' || tenant_id || ':' || run_id),
  CONSTRAINT execution_issue_links_unlinked_ck CHECK (
    (link_state = 'UNLINKED') = (unlinked_at IS NOT NULL AND unlinked_by IS NOT NULL))
);

-- One live link per run, issue and role; UNLINKED history does not count.
CREATE UNIQUE INDEX IF NOT EXISTS execution_issue_links_active_key
  ON public.execution_issue_links (tenant_id, run_id, jira_issue_id, link_role)
  WHERE link_state <> 'UNLINKED';
CREATE INDEX IF NOT EXISTS execution_issue_links_issue_idx
  ON public.execution_issue_links (tenant_id, jira_issue_id);
CREATE INDEX IF NOT EXISTS execution_issue_links_run_idx
  ON public.execution_issue_links (tenant_id, run_id);
-- Link sweep order (S15 design §7.2).
CREATE INDEX IF NOT EXISTS execution_issue_links_sweep_idx
  ON public.execution_issue_links (tenant_id, last_synced_at)
  WHERE link_state IN ('ACTIVE', 'INACCESSIBLE_TO_APP');

-- ---------------------------------------------------------------------------------------------
SELECT kernel.apply_tenant_rls('public.execution_issue_links');

-- Grants (class M, no DELETE). The run, issue, role and provenance columns are never updated.
REVOKE ALL ON public.execution_issue_links FROM pos_app;
GRANT SELECT, INSERT ON public.execution_issue_links TO pos_app;
GRANT UPDATE (jira_issue_key_cached, jira_project_id, jira_project_key_cached, link_state,
  last_known_status_name, last_known_status_category, source_updated_at, last_synced_at,
  consecutive_access_failures, backlink_job_id, remote_link_global_id, unlinked_at, unlinked_by,
  updated_at, revision) ON public.execution_issue_links TO pos_app;

SELECT kernel.set_mutability('public.execution_issue_links', 'M');
