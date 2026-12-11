-- 0004_kernel_outbox
-- Transactional outbox (S02 design §3.2; §16.4, S02-DR-080/081/097, D-25). Listed as 0003 in the
-- S02 plan; numbered by landing order (S02 design §3.12, S01-DR-061). Idempotent DDL only.

SET LOCAL lock_timeout = '5s';
SET LOCAL statement_timeout = '5min';

CREATE TABLE IF NOT EXISTS kernel.outbox_events (
  id text NOT NULL CONSTRAINT outbox_id_ck CHECK (id ~ '^obx_[0-7][0-9A-HJKMNP-TV-Z]{25}$'),
  seq bigint GENERATED ALWAYS AS IDENTITY,
  tenant_id text NOT NULL
    CONSTRAINT outbox_tenant_ck CHECK (tenant_id ~ '^tnt_[0-7][0-9A-HJKMNP-TV-Z]{25}$'),
  event_type text NOT NULL CONSTRAINT outbox_event_type_ck CHECK (event_type ~ '^[A-Z][A-Za-z0-9]{2,63}$'),
  schema_version text NOT NULL
    CONSTRAINT outbox_schema_version_ck CHECK (schema_version ~ '^[1-9][0-9]{0,3}$'),
  aggregate_type text NOT NULL
    CONSTRAINT outbox_aggregate_type_ck CHECK (aggregate_type ~ '^[a-z][a-z0-9_]{1,63}$'),
  aggregate_id text NOT NULL CONSTRAINT outbox_aggregate_id_ck CHECK (length(aggregate_id) BETWEEN 1 AND 64),
  aggregate_revision bigint NOT NULL
    CONSTRAINT outbox_aggregate_revision_ck CHECK (aggregate_revision >= 0),
  partition_key text NOT NULL
    CONSTRAINT outbox_partition_key_ck CHECK (length(partition_key) BETWEEN 1 AND 160),
  occurred_at timestamptz NOT NULL,
  correlation_id text NOT NULL
    CONSTRAINT outbox_correlation_ck CHECK (correlation_id ~ '^cor_[0-7][0-9A-HJKMNP-TV-Z]{25}$'),
  causation_id text CONSTRAINT outbox_causation_ck CHECK (length(causation_id) BETWEEN 1 AND 128),
  data_origin text NOT NULL
    CONSTRAINT outbox_data_origin_ck CHECK (data_origin IN ('LIVE', 'SYNTHETIC', 'SANDBOX', 'RETROSPECTIVE')),
  envelope jsonb NOT NULL CONSTRAINT outbox_envelope_ck CHECK (jsonb_typeof(envelope) = 'object'),
  -- Canonical bytes; each definition enforces its own limit, 16 KiB by default (S02-DR-141: ≤ 64 KiB).
  envelope_bytes integer NOT NULL
    CONSTRAINT outbox_envelope_bytes_ck CHECK (envelope_bytes BETWEEN 1 AND 65536),
  status text NOT NULL DEFAULT 'PENDING'
    CONSTRAINT outbox_status_ck CHECK (status IN ('PENDING', 'PUBLISHED', 'DEAD_LETTERED')),
  attempts smallint NOT NULL DEFAULT 0 CONSTRAINT outbox_attempts_ck CHECK (attempts BETWEEN 0 AND 10),
  available_at timestamptz NOT NULL DEFAULT now(),
  published_at timestamptz,
  last_error_code text CONSTRAINT outbox_last_error_code_ck CHECK (last_error_code ~ '^[A-Za-z0-9_.:-]{1,64}$'),
  created_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT outbox_events_pk PRIMARY KEY (id),
  CONSTRAINT outbox_events_seq_uq UNIQUE (seq),
  CONSTRAINT outbox_published_ck CHECK ((status = 'PUBLISHED') = (published_at IS NOT NULL))
);

CREATE INDEX IF NOT EXISTS outbox_pending_idx ON kernel.outbox_events (seq) WHERE status = 'PENDING';
CREATE INDEX IF NOT EXISTS outbox_aggregate_idx
  ON kernel.outbox_events (tenant_id, aggregate_type, aggregate_id, seq);
CREATE INDEX IF NOT EXISTS outbox_correlation_idx ON kernel.outbox_events (tenant_id, correlation_id);
CREATE INDEX IF NOT EXISTS outbox_published_purge_idx
  ON kernel.outbox_events (published_at) WHERE status = 'PUBLISHED';

-- Wakes the publisher once per inserting statement; the payload carries no tenant data.
SELECT kernel.ensure_trigger('kernel.outbox_events', 'outbox_notify',
  'AFTER INSERT ON $table FOR EACH STATEMENT EXECUTE FUNCTION kernel.notify_outbox()');

SELECT kernel.apply_kernel_table('kernel.outbox_events');
SELECT kernel.apply_status_only_update('kernel.outbox_events',
  ARRAY['status', 'attempts', 'available_at', 'published_at', 'last_error_code']);
-- Purge of published rows after 7 days (S02-DR-097) runs as pos_kernel.
GRANT DELETE ON kernel.outbox_events TO pos_kernel;
