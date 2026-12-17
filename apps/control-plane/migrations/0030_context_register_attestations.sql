-- 0030_context_register_attestations
-- Issue-security attestations of the authoritative registers (S05 design §4.6, §5.6; T05-016 thin;
-- architecture R-03): one row per tenant and register, written when a Jira administrator's own read
-- confirmed that no issue-security scheme applies to the register's projects. Resolution reads it
-- for every viewer, so their register coverage can be complete. Class M: a later check replaces
-- the named columns; pos_app never deletes. Idempotent DDL only.

SET LOCAL lock_timeout = '5s';
SET LOCAL statement_timeout = '5min';

CREATE TABLE IF NOT EXISTS public.context_register_attestations (
  tenant_id text NOT NULL
    CONSTRAINT context_register_attestations_tenant_fk REFERENCES public.tenants (id),
  register_key text NOT NULL
    CONSTRAINT context_register_attestations_key_ck CHECK (register_key ~ '^[a-z][A-Za-z0-9]{0,63}$'),
  project_ids text[] NOT NULL
    CONSTRAINT context_register_attestations_projects_ck CHECK (
      cardinality(project_ids) BETWEEN 1 AND 20
      AND array_to_string(project_ids, ',') ~ '^[0-9]{1,20}(,[0-9]{1,20})*$'),
  -- accountId of the attesting admin (personal data).
  attested_by text NOT NULL
    CONSTRAINT context_register_attestations_by_ck CHECK (char_length(attested_by) BETWEEN 1 AND 128),
  attested_at timestamptz NOT NULL,
  verified_via_api boolean NOT NULL,
  revision integer NOT NULL DEFAULT 1
    CONSTRAINT context_register_attestations_revision_ck CHECK (revision >= 1),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT context_register_attestations_pkey PRIMARY KEY (tenant_id, register_key)
);

SELECT kernel.apply_tenant_rls('public.context_register_attestations');
REVOKE ALL ON public.context_register_attestations FROM pos_app;
GRANT SELECT, INSERT ON public.context_register_attestations TO pos_app;
GRANT UPDATE (project_ids, attested_by, attested_at, verified_via_api, revision, updated_at)
  ON public.context_register_attestations TO pos_app;
SELECT kernel.set_mutability('public.context_register_attestations', 'M');
