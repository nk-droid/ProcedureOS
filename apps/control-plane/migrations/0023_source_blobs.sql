-- 0022_source_blobs
-- Snapshot blob storage in Postgres (S04 design §4.5, S04-DR-011, S04-DR-014): the bytes behind the
-- module's ObjectStore port until the shared kernel object store (IF-56) lands, so a deployment
-- needs no S3. Numbered after the round-4 migrations; renumbered by landing order at merge
-- (S01-DR-061). Idempotent DDL only.
--
-- One row per object key. Keys are content-addressed and tenant-prefixed
-- (`t/{tenantId}/sources/{sourceId}/{sha256hex}.{raw|norm}.json.gz`), built by the server, never by
-- a client; the CHECK pins the prefix to the row's tenant, so RLS and the key agree. A key's bytes
-- never change (insert-only): a re-put is `ON CONFLICT DO NOTHING`, and orphan collection (T04-028,
-- R2) runs as a privileged role. Bodies are gzip, so Postgres does not try to compress them again.

SET LOCAL lock_timeout = '5s';
SET LOCAL statement_timeout = '5min';

CREATE TABLE IF NOT EXISTS public.source_blobs (
  tenant_id text NOT NULL CONSTRAINT source_blobs_tenant_fk REFERENCES public.tenants (id),
  object_key text NOT NULL CONSTRAINT source_blobs_key_ck CHECK (
    char_length(object_key) <= 1024
    AND object_key ~ '^t/tnt_[0-7][0-9A-HJKMNP-TV-Z]{25}/[A-Za-z0-9_./-]+$'
    AND starts_with(object_key, 't/' || tenant_id || '/')
    AND strpos(object_key, '..') = 0),
  content_type text NOT NULL CONSTRAINT source_blobs_content_type_ck CHECK (
    content_type ~ '^[a-z]+/[a-z0-9.+-]{1,100}$'),
  size_bytes integer NOT NULL,
  -- 16 MiB: a 5 MiB body (S04-DR-009) and its normalized model, compressed, fit with room.
  bytes bytea NOT NULL CONSTRAINT source_blobs_bytes_ck CHECK (octet_length(bytes) <= 16777216),
  created_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT source_blobs_pkey PRIMARY KEY (tenant_id, object_key),
  CONSTRAINT source_blobs_size_ck CHECK (size_bytes = octet_length(bytes))
);

ALTER TABLE public.source_blobs ALTER COLUMN bytes SET STORAGE EXTERNAL;

SELECT kernel.apply_tenant_rls('public.source_blobs');
REVOKE ALL ON public.source_blobs FROM pos_app;
SELECT kernel.apply_insert_only('public.source_blobs');
