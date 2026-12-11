-- 0009_integration_connections
-- Integration connections (S15 design §3.1; INT-005). One connection per adapter key and tenant;
-- jobs (0010) and adapter health (0012) reference it by the composite (tenant_id, id), so a row
-- cannot point at another tenant's connection. OFFLINE_FIXTURE adapters are sandbox-only and never
-- persisted (INV-13). Uninstall moves status to UNINSTALLED; pos_app never deletes. Listed as 0150
-- in the S15 plan; numbered by landing order (S01-DR-061). Idempotent DDL only.

SET LOCAL lock_timeout = '5s';
SET LOCAL statement_timeout = '5min';

-- ---------------------------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.integration_connections (
  id text NOT NULL
    CONSTRAINT integration_connections_id_ck CHECK (id ~ '^ixn_[0-7][0-9A-HJKMNP-TV-Z]{25}$'),
  tenant_id text NOT NULL
    CONSTRAINT integration_connections_tenant_fk REFERENCES public.tenants (id),
  -- IntegrationProvider (S15 design §15, P-15-04).
  provider text NOT NULL CONSTRAINT integration_connections_provider_ck CHECK (provider IN (
    'JIRA', 'CONFLUENCE', 'JSM', 'TEAMWORK_GRAPH', 'GRAPH_CONNECTOR', 'REFERENCE_EXTERNAL',
    'CUSTOM_SDK')),
  -- e.g. 'adapter:jira-work-items'; the version is a separate column.
  adapter_key text NOT NULL
    CONSTRAINT integration_connections_adapter_key_ck CHECK (adapter_key ~ '^adapter:[a-z0-9][a-z0-9._-]{0,63}$'),
  adapter_version text NOT NULL
    CONSTRAINT integration_connections_adapter_version_ck CHECK (
      adapter_version ~ '^(0|[1-9][0-9]{0,8})\.(0|[1-9][0-9]{0,8})\.(0|[1-9][0-9]{0,8})$'),
  -- AdapterMode minus OFFLINE_FIXTURE, which is resolvable only in sandbox contexts (INV-13).
  mode text NOT NULL DEFAULT 'LIVE'
    CONSTRAINT integration_connections_mode_ck CHECK (mode IN ('LIVE', 'REFERENCE')),
  -- IntegrationConnectionStatus (P-15-04).
  status text NOT NULL DEFAULT 'ACTIVE' CONSTRAINT integration_connections_status_ck CHECK (status IN (
    'NOT_CONFIGURED', 'ACTIVE', 'DEGRADED', 'AUTH_FAILED', 'DISABLED', 'UNINSTALLED')),
  -- Provider config (S15 design §3.1.1), validated by the module's Zod schemas; never secrets.
  config jsonb NOT NULL DEFAULT '{}'
    CONSTRAINT integration_connections_config_ck CHECK (
      jsonb_typeof(config) = 'object' AND octet_length(config::text) <= 65536),
  -- sha256 over the RFC 8785 canonical JSON of config.
  config_hash text NOT NULL
    CONSTRAINT integration_connections_config_hash_ck CHECK (config_hash ~ '^sha256:[0-9a-f]{64}$'),
  -- R3 SDK adapters only: the secret-manager key name, never the secret.
  secret_ref text
    CONSTRAINT integration_connections_secret_ref_ck CHECK (
      secret_ref IS NULL
      OR (provider = 'CUSTOM_SDK' AND secret_ref ~ '^[A-Za-z0-9][A-Za-z0-9/_.-]{0,255}$')),
  -- ActionCapabilities snapshot at configure time.
  capabilities jsonb NOT NULL
    CONSTRAINT integration_connections_capabilities_ck CHECK (
      jsonb_typeof(capabilities) = 'object' AND octet_length(capabilities::text) <= 16384),
  data_origin text NOT NULL DEFAULT 'LIVE' CONSTRAINT integration_connections_data_origin_ck
    CHECK (data_origin IN ('LIVE', 'SYNTHETIC', 'SANDBOX', 'RETROSPECTIVE')),
  namespace text CONSTRAINT integration_connections_namespace_ck CHECK (namespace ~ '^demo:[a-z0-9-]{1,40}$'),
  created_by text NOT NULL CONSTRAINT integration_connections_created_by_ck
    CHECK (created_by ~ '^(user|agent|app|job):' AND length(created_by) <= 400),
  updated_by text NOT NULL CONSTRAINT integration_connections_updated_by_ck
    CHECK (updated_by ~ '^(user|agent|app|job):' AND length(updated_by) <= 400),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  revision bigint NOT NULL DEFAULT 1 CONSTRAINT integration_connections_revision_ck CHECK (revision >= 1),
  CONSTRAINT integration_connections_pkey PRIMARY KEY (id),
  CONSTRAINT integration_connections_adapter_key UNIQUE (tenant_id, adapter_key),
  -- Target of the composite foreign keys in 0010 and 0012.
  CONSTRAINT integration_connections_tenant_key UNIQUE (tenant_id, id)
);

CREATE INDEX IF NOT EXISTS integration_connections_status_idx
  ON public.integration_connections (tenant_id, provider, status);

-- ---------------------------------------------------------------------------------------------
SELECT kernel.apply_tenant_rls('public.integration_connections');

-- Grants (class M, no DELETE). Identity, provider and provenance columns are never updated.
REVOKE ALL ON public.integration_connections FROM pos_app;
GRANT SELECT, INSERT ON public.integration_connections TO pos_app;
GRANT UPDATE (adapter_version, mode, status, config, config_hash, secret_ref, capabilities,
  updated_by, updated_at, revision) ON public.integration_connections TO pos_app;

SELECT kernel.set_mutability('public.integration_connections', 'M');
