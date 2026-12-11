-- 0012_integration_adapter_health
-- Adapter health per connection and check (S15 design §3.4; INT-005). One row per (tenant,
-- connection, check key), upserted by scheduled, manual, passive and reported checks. Rows hold
-- sanitized detail only: error codes and probe keys, never upstream text. pos_app never deletes.
-- Listed as 0153 in the S15 plan; numbered by landing order (S01-DR-061). Idempotent DDL only.

SET LOCAL lock_timeout = '5s';
SET LOCAL statement_timeout = '5min';

-- Helpers for the CHECK constraints below.
CREATE SCHEMA IF NOT EXISTS integration;
GRANT USAGE ON SCHEMA integration TO pos_app;

-- permission_gaps: at most 200 PermissionGap objects (S15 design §3.4).
CREATE OR REPLACE FUNCTION integration.valid_permission_gaps(gaps jsonb) RETURNS boolean
LANGUAGE sql IMMUTABLE STRICT SECURITY INVOKER SET search_path = pg_catalog AS $$
  SELECT CASE
    WHEN jsonb_typeof(gaps) <> 'array' THEN false
    WHEN jsonb_array_length(gaps) > 200 THEN false
    ELSE NOT EXISTS (
      SELECT 1 FROM jsonb_array_elements(gaps) AS g
       WHERE CASE
         WHEN jsonb_typeof(g) <> 'object' THEN true
         WHEN g - ARRAY['kind', 'target', 'detectedAt', 'remediationKey'] <> '{}'::jsonb THEN true
         WHEN coalesce(g ->> 'kind', '') NOT IN ('PROJECT_NOT_BROWSABLE_BY_APP',
           'PROJECT_CREATE_NOT_PERMITTED', 'SPACE_NOT_READABLE_BY_APP', 'SCOPE_NOT_EFFECTIVE',
           'GRAPH_SCOPE_MISSING', 'ENTITY_PROPERTY_NOT_INDEXED') THEN true
         WHEN jsonb_typeof(g -> 'target') IS DISTINCT FROM 'object' THEN true
         WHEN (g -> 'target') - ARRAY['projectId', 'projectKey', 'spaceKey', 'scope', 'queryId']
           <> '{}'::jsonb THEN true
         WHEN jsonb_typeof(g -> 'detectedAt') IS DISTINCT FROM 'string' THEN true
         ELSE coalesce(g ->> 'remediationKey', '') !~ '^pos\.admin\.gap\.[A-Za-z0-9.]{1,100}$'
       END)
  END
$$;

-- known_limitations: at most 50 {messageKey, since} objects (S15 design §3.4).
CREATE OR REPLACE FUNCTION integration.valid_known_limitations(items jsonb) RETURNS boolean
LANGUAGE sql IMMUTABLE STRICT SECURITY INVOKER SET search_path = pg_catalog AS $$
  SELECT CASE
    WHEN jsonb_typeof(items) <> 'array' THEN false
    WHEN jsonb_array_length(items) > 50 THEN false
    ELSE NOT EXISTS (
      SELECT 1 FROM jsonb_array_elements(items) AS l
       WHERE CASE
         WHEN jsonb_typeof(l) <> 'object' THEN true
         WHEN l - ARRAY['messageKey', 'since'] <> '{}'::jsonb THEN true
         WHEN jsonb_typeof(l -> 'since') IS DISTINCT FROM 'string' THEN true
         ELSE coalesce(l ->> 'messageKey', '') !~ '^pos\.[A-Za-z0-9.]{1,195}$'
       END)
  END
$$;

-- ---------------------------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.adapter_health (
  tenant_id text NOT NULL CONSTRAINT adapter_health_tenant_fk REFERENCES public.tenants (id),
  -- S05 Graph adapters get a connection row with provider TEAMWORK_GRAPH.
  connection_id text NOT NULL,
  check_key text NOT NULL CONSTRAINT adapter_health_check_key_ck CHECK (
    check_key IN ('reachability', 'app_read_access', 'token_availability', 'event_delivery')
    OR check_key ~ '^scope_probe:[a-z][a-z0-9:._-]{0,127}$'
    OR check_key ~ '^project_access:[0-9]{1,20}$'
    OR check_key ~ '^graph_query:[A-Za-z0-9][A-Za-z0-9._-]{0,127}$'),
  adapter_key text NOT NULL
    CONSTRAINT adapter_health_adapter_key_ck CHECK (adapter_key ~ '^adapter:[a-z0-9][a-z0-9._-]{0,63}$'),
  -- AdapterHealthStatus (S15 design §15, P-15-04).
  status text NOT NULL DEFAULT 'UNKNOWN' CONSTRAINT adapter_health_status_ck CHECK (status IN (
    'HEALTHY', 'DEGRADED', 'FAILING', 'UNKNOWN', 'NOT_APPLICABLE')),
  last_checked_at timestamptz,
  last_success_at timestamptz,
  last_failure_at timestamptz,
  consecutive_failures integer NOT NULL DEFAULT 0
    CONSTRAINT adapter_health_failures_ck CHECK (consecutive_failures >= 0),
  -- From gateway metrics.
  latency_p95_ms_1h integer CONSTRAINT adapter_health_latency_ck CHECK (latency_p95_ms_1h >= 0),
  error_rate_1h numeric(5, 4) CONSTRAINT adapter_health_error_rate_ck CHECK (error_rate_1h BETWEEN 0 AND 1),
  permission_gaps jsonb NOT NULL DEFAULT '[]'
    CONSTRAINT adapter_health_gaps_ck CHECK (integration.valid_permission_gaps(permission_gaps)),
  -- e.g. Graph Preview limits reported by S05.
  known_limitations jsonb NOT NULL DEFAULT '[]'
    CONSTRAINT adapter_health_limitations_ck CHECK (integration.valid_known_limitations(known_limitations)),
  -- Sanitized {lastErrorCode?, probeEndpointKey?}.
  detail jsonb NOT NULL DEFAULT '{}'
    CONSTRAINT adapter_health_detail_ck CHECK (
      jsonb_typeof(detail) = 'object'
      AND detail - ARRAY['lastErrorCode', 'probeEndpointKey'] = '{}'::jsonb),
  checked_by text NOT NULL CONSTRAINT adapter_health_checked_by_ck CHECK (checked_by IN (
    'SCHEDULED', 'MANUAL', 'PASSIVE', 'REPORTED')),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  revision bigint NOT NULL DEFAULT 1 CONSTRAINT adapter_health_revision_ck CHECK (revision >= 1),
  CONSTRAINT adapter_health_pkey PRIMARY KEY (tenant_id, connection_id, check_key),
  CONSTRAINT adapter_health_connection_fk FOREIGN KEY (tenant_id, connection_id)
    REFERENCES public.integration_connections (tenant_id, id)
);

-- ---------------------------------------------------------------------------------------------
SELECT kernel.apply_tenant_rls('public.adapter_health');

-- Grants (class M, no DELETE). The key and adapter columns are never updated.
REVOKE ALL ON public.adapter_health FROM pos_app;
GRANT SELECT, INSERT ON public.adapter_health TO pos_app;
GRANT UPDATE (status, last_checked_at, last_success_at, last_failure_at, consecutive_failures,
  latency_p95_ms_1h, error_rate_1h, permission_gaps, known_limitations, detail, checked_by,
  updated_at, revision) ON public.adapter_health TO pos_app;

SELECT kernel.set_mutability('public.adapter_health', 'M');
