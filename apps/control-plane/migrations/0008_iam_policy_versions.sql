-- 0008_iam_policy_versions
-- Immutable authorization policy snapshots (S03 design §3.10, §5.5; S03-DR-047). Every IAM change
-- inserts the next version_no for its tenant and advances tenants.current_policy_version_*; the
-- composite foreign key below keeps that pointer on a version of the same tenant with the same
-- number. pos_app may only insert and read versions (class I). Idempotent DDL only.

SET LOCAL lock_timeout = '5s';
SET LOCAL statement_timeout = '5min';

CREATE TABLE IF NOT EXISTS public.authorization_policy_versions (
  id text NOT NULL
    CONSTRAINT authorization_policy_versions_id_ck CHECK (id ~ '^apv_[0-7][0-9A-HJKMNP-TV-Z]{25}$'),
  tenant_id text NOT NULL
    CONSTRAINT authorization_policy_versions_tenant_fk REFERENCES public.tenants (id),
  version_no bigint NOT NULL CONSTRAINT authorization_policy_versions_no_ck CHECK (version_no >= 1),
  -- sha256 over the RFC 8785 canonical JSON of the snapshot.
  content_hash text NOT NULL
    CONSTRAINT authorization_policy_versions_hash_ck CHECK (content_hash ~ '^sha256:[0-9a-f]{64}$'),
  -- The snapshot, or its gzip when the canonical JSON exceeds 1 MB.
  content jsonb CONSTRAINT authorization_policy_versions_content_ck CHECK (jsonb_typeof(content) = 'object'),
  content_gzip bytea,
  cause text NOT NULL CONSTRAINT authorization_policy_versions_cause_ck CHECK (cause IN (
    'TENANT_PROVISIONED', 'ROLE_CHANGED', 'MEMBER_CHANGED', 'MAPPING_CHANGED', 'SOD_CHANGED',
    'DELEGATION_CHANGED', 'APP_CONTEXT_GRANT_CHANGED', 'TEMPLATE_UPGRADE',
    'PUBLICATION_POLICY_CHANGED')),
  caused_by_command text NOT NULL
    CONSTRAINT authorization_policy_versions_command_ck CHECK (caused_by_command ~ '^[a-z][a-zA-Z0-9]{1,63}$'),
  correlation_id text NOT NULL
    CONSTRAINT authorization_policy_versions_correlation_ck CHECK (correlation_id ~ '^cor_[0-7][0-9A-HJKMNP-TV-Z]{25}$'),
  created_by text NOT NULL
    CONSTRAINT authorization_policy_versions_created_by_ck CHECK (created_by ~ '^(user|agent|app|job):' AND length(created_by) <= 400),
  created_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT authorization_policy_versions_pkey PRIMARY KEY (id),
  CONSTRAINT authorization_policy_versions_no_key UNIQUE (tenant_id, version_no),
  -- Target of the tenants pointer below.
  CONSTRAINT authorization_policy_versions_pointer_key UNIQUE (tenant_id, id, version_no),
  CONSTRAINT authorization_policy_versions_payload_ck CHECK (num_nonnulls(content, content_gzip) = 1)
);

SELECT kernel.apply_tenant_rls('public.authorization_policy_versions');
REVOKE ALL ON public.authorization_policy_versions FROM pos_app;
SELECT kernel.apply_insert_only('public.authorization_policy_versions');

-- tenants.current_policy_version_* names a version of the same tenant (S03-DR-012), or none
-- before the first. Deferred, so a bump may update the pointer before inserting the version.
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
     WHERE conrelid = 'public.tenants'::regclass AND conname = 'tenants_policy_version_fk'
  ) THEN
    ALTER TABLE public.tenants
      ADD CONSTRAINT tenants_policy_version_fk
        FOREIGN KEY (id, current_policy_version_id, current_policy_version_no)
        REFERENCES public.authorization_policy_versions (tenant_id, id, version_no)
        DEFERRABLE INITIALLY DEFERRED,
      ADD CONSTRAINT tenants_policy_version_pair_ck
        CHECK ((current_policy_version_id IS NULL) = (current_policy_version_no = 0));
  END IF;
END
$$;
