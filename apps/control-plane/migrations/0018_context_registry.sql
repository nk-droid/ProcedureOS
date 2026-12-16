-- 0018_context_registry
-- The context registry (S05 design §3.2–3.3, IF-14): fact schemas and registered context
-- contracts. Both are insert-only (class I): a schema or contract version never changes once
-- stored (S05-DR-039, -048). A published contract is unique per key and version; sandbox drafts
-- may re-register a version with new content, unique per content hash. Bodies are the canonical
-- JSON the module validated; the CHECKs repeat the invariants a stored row must never break.
-- Idempotent DDL only.

SET LOCAL lock_timeout = '5s';
SET LOCAL statement_timeout = '5min';

CREATE SCHEMA IF NOT EXISTS context;
GRANT USAGE ON SCHEMA context TO pos_app;

-- Every element of refs matches pattern; an empty array passes.
CREATE OR REPLACE FUNCTION context.refs_match(refs text[], pattern text) RETURNS boolean
LANGUAGE sql IMMUTABLE STRICT SECURITY INVOKER SET search_path = pg_catalog AS $$
  SELECT coalesce(bool_and(r ~ pattern AND length(r) <= 160), true) FROM unnest(refs) AS r
$$;

-- context_contracts.registered_for: {procedureVersionId?, artifactHash?, sandboxRunId?}, strings.
CREATE OR REPLACE FUNCTION context.valid_registered_for(value jsonb) RETURNS boolean
LANGUAGE sql IMMUTABLE STRICT SECURITY INVOKER SET search_path = pg_catalog AS $$
  SELECT jsonb_typeof(value) = 'object'
     AND value - ARRAY['procedureVersionId', 'artifactHash', 'sandboxRunId'] = '{}'::jsonb
     AND coalesce(jsonb_typeof(value -> 'procedureVersionId'), 'string') = 'string'
     AND coalesce(jsonb_typeof(value -> 'artifactHash'), 'string') = 'string'
     AND coalesce(jsonb_typeof(value -> 'sandboxRunId'), 'string') = 'string'
     AND octet_length(value::text) <= 512
$$;

-- ---------------------------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.fact_schemas (
  id text NOT NULL CONSTRAINT fact_schemas_id_ck CHECK (id ~ '^fsc_[0-7][0-9A-HJKMNP-TV-Z]{25}$'),
  tenant_id text NOT NULL CONSTRAINT fact_schemas_tenant_fk REFERENCES public.tenants (id),
  -- S05-DR-049: schema:<key>@<major>.<minor>.<patch>.
  schema_ref text NOT NULL
    CONSTRAINT fact_schemas_ref_ck CHECK (schema_ref ~ '^schema:[a-z0-9][a-z0-9.-]{0,80}@[0-9]+\.[0-9]+\.[0-9]+$'),
  schema_key text NOT NULL,
  schema_version text NOT NULL,
  -- FactSchemaV1, as the module validated it.
  body jsonb NOT NULL
    CONSTRAINT fact_schemas_body_ck CHECK (
      jsonb_typeof(body) = 'object' AND body ->> 'ref' = schema_ref
      AND octet_length(body::text) <= 65536),
  body_hash text NOT NULL CONSTRAINT fact_schemas_hash_ck CHECK (body_hash ~ '^sha256:[0-9a-f]{64}$'),
  origin text NOT NULL
    CONSTRAINT fact_schemas_origin_ck CHECK (origin IN ('BUILTIN', 'INDUSTRY_PROFILE', 'TENANT')),
  -- The industry profile that supplied the schema, e.g. profile:scoped-quality@1.0.0.
  provided_by text
    CONSTRAINT fact_schemas_provided_by_ck CHECK (provided_by ~ '^profile:[a-z0-9][a-z0-9.-]{0,80}@[0-9]+\.[0-9]+\.[0-9]+$'),
  created_by text NOT NULL
    CONSTRAINT fact_schemas_created_by_ck CHECK (created_by ~ '^(user|agent|app|job):' AND length(created_by) <= 400),
  created_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT fact_schemas_pkey PRIMARY KEY (id),
  CONSTRAINT fact_schemas_ref_key UNIQUE (tenant_id, schema_ref),
  CONSTRAINT fact_schemas_tenant_key UNIQUE (tenant_id, id),
  CONSTRAINT fact_schemas_split_ck CHECK (schema_ref = 'schema:' || schema_key || '@' || schema_version),
  CONSTRAINT fact_schemas_provider_ck CHECK ((origin = 'INDUSTRY_PROFILE') = (provided_by IS NOT NULL))
);

-- ---------------------------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.context_contracts (
  id text NOT NULL CONSTRAINT context_contracts_id_ck CHECK (id ~ '^cct_[0-7][0-9A-HJKMNP-TV-Z]{25}$'),
  tenant_id text NOT NULL CONSTRAINT context_contracts_tenant_fk REFERENCES public.tenants (id),
  -- Assigned by the compiler; defaults to the procedure key (P-05-16).
  contract_key text NOT NULL
    CONSTRAINT context_contracts_key_ck CHECK (contract_key ~ '^[a-z0-9][a-z0-9.-]{0,80}$'),
  contract_version text NOT NULL
    CONSTRAINT context_contracts_version_ck CHECK (
      contract_version ~ '^(0|[1-9][0-9]{0,8})\.(0|[1-9][0-9]{0,8})\.(0|[1-9][0-9]{0,8})$'),
  contract_ref text NOT NULL,
  -- sha256 over the RFC 8785 canonical JSON of body (S05-DR-039).
  contract_hash text NOT NULL
    CONSTRAINT context_contracts_hash_ck CHECK (contract_hash ~ '^sha256:[0-9a-f]{64}$'),
  -- ContextContractV1. An empty result never means "clear" (S05-DR-031).
  body jsonb NOT NULL
    CONSTRAINT context_contracts_body_ck CHECK (
      jsonb_typeof(body) = 'object'
      AND body ->> 'key' = contract_key AND body ->> 'version' = contract_version
      AND body -> 'noResultsMeansClear' = 'false'::jsonb
      AND octet_length(body::text) <= 262144),
  fact_schema_refs text[] NOT NULL
    CONSTRAINT context_contracts_schema_refs_ck CHECK (
      cardinality(fact_schema_refs) BETWEEN 1 AND 32
      AND context.refs_match(fact_schema_refs, '^schema:[a-z0-9][a-z0-9.-]{0,80}@[0-9]+\.[0-9]+\.[0-9]+$')),
  -- Discovery ∪ authoritative adapters.
  adapter_refs text[] NOT NULL
    CONSTRAINT context_contracts_adapter_refs_ck CHECK (
      cardinality(adapter_refs) <= 20
      AND context.refs_match(adapter_refs, '^adapter:[a-z0-9][a-z0-9.-]{0,80}@[0-9]+\.[0-9]+\.[0-9]+$')),
  -- What the registration was for, as S09 supplies it.
  registered_for jsonb NOT NULL DEFAULT '{}'
    CONSTRAINT context_contracts_registered_for_ck CHECK (context.valid_registered_for(registered_for)),
  data_origin text NOT NULL
    CONSTRAINT context_contracts_data_origin_ck CHECK (
      data_origin IN ('LIVE', 'SYNTHETIC', 'SANDBOX', 'RETROSPECTIVE')),
  namespace text CONSTRAINT context_contracts_namespace_ck CHECK (namespace ~ '^demo:[a-z0-9-]{1,40}$'),
  created_by text NOT NULL
    CONSTRAINT context_contracts_created_by_ck CHECK (created_by ~ '^(user|agent|app|job):' AND length(created_by) <= 400),
  created_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT context_contracts_pkey PRIMARY KEY (id),
  CONSTRAINT context_contracts_tenant_key UNIQUE (tenant_id, id),
  CONSTRAINT context_contracts_ref_ck CHECK (
    contract_ref = 'context-contract:' || contract_key || '@' || contract_version)
);

-- One published contract per key and version; a sandbox draft per version and content.
CREATE UNIQUE INDEX IF NOT EXISTS ux_cct_published
  ON public.context_contracts (tenant_id, contract_key, contract_version)
  WHERE data_origin <> 'SANDBOX';
CREATE UNIQUE INDEX IF NOT EXISTS ux_cct_sandbox
  ON public.context_contracts (tenant_id, contract_key, contract_version, contract_hash)
  WHERE data_origin = 'SANDBOX';
CREATE INDEX IF NOT EXISTS ix_cct_hash ON public.context_contracts (tenant_id, contract_hash);

SELECT kernel.apply_tenant_rls('public.fact_schemas');
SELECT kernel.apply_tenant_rls('public.context_contracts');

REVOKE ALL ON public.fact_schemas, public.context_contracts FROM pos_app;
SELECT kernel.apply_insert_only('public.fact_schemas');
SELECT kernel.apply_insert_only('public.context_contracts');
