-- 0015_kernel_inbound
-- Inbound dedupe ledger (S02 design §3.3; S02-DR-083, S02-DR-096, S02-DR-098, NFR-REL-003,
-- INV-08). Listed as 0004 in the S02 plan; numbered by landing order (S02 design §3.12,
-- S01-DR-061). Idempotent DDL only.
--
-- One row per event a consumer received: internal deliveries (`INTERNAL_EVENT`, dedupe key = the
-- outbox event ID), Forge product and lifecycle events (`FORGE_EVENT`, T02-038) and
-- reconciliation passes. The unique key makes a redelivery a duplicate; `ordering_key` and
-- `ordering_revision` let `REVISION_MONOTONIC` consumers skip stale revisions.
--
-- Retention (S02-DR-098; purge task T02-036, run as pos_kernel): rows in PROCESSED or IGNORED_*
-- are deleted 30 days after `processed_at` (`inbound_purge_idx`), except the highest-revision
-- PROCESSED row per (tenant_id, consumer_key, ordering_key), which keeps the monotonic guard;
-- DEAD_LETTERED rows stay until their dead-letter item (`dlq_item_id`) is resolved + 30 days.

SET LOCAL lock_timeout = '5s';
SET LOCAL statement_timeout = '5min';

CREATE TABLE IF NOT EXISTS kernel.inbound_events (
  id text NOT NULL CONSTRAINT inbound_id_ck CHECK (id ~ '^ibe_[0-7][0-9A-HJKMNP-TV-Z]{25}$'),
  tenant_id text NOT NULL
    CONSTRAINT inbound_tenant_ck CHECK (tenant_id ~ '^tnt_[0-7][0-9A-HJKMNP-TV-Z]{25}$'),
  source text NOT NULL
    CONSTRAINT inbound_source_ck CHECK (source IN ('FORGE_EVENT', 'INTERNAL_EVENT', 'RECONCILIATION')),
  -- A consumer key (`runtime-timers`) or `forge:<eventKind>`.
  consumer_key text NOT NULL
    CONSTRAINT inbound_consumer_key_ck CHECK (consumer_key ~ '^[a-z][A-Za-z0-9:._-]{2,159}$'),
  -- Platform delivery ID [VERIFY: SPK-03], outbox event ID, or `sha256:` payload hash.
  dedupe_key text NOT NULL CONSTRAINT inbound_dedupe_key_ck CHECK (
    length(dedupe_key) BETWEEN 1 AND 200 AND dedupe_key !~ '[[:space:][:cntrl:]]'),
  -- Forge event kind, or `eventType@schemaVersion`.
  event_kind text NOT NULL CONSTRAINT inbound_event_kind_ck CHECK (
    length(event_kind) BETWEEN 1 AND 160 AND event_kind !~ '[[:space:][:cntrl:]]'),
  status text NOT NULL DEFAULT 'RECEIVED' CONSTRAINT inbound_status_ck CHECK (status IN (
    'RECEIVED', 'PROCESSING', 'PROCESSED', 'IGNORED_DUPLICATE', 'IGNORED_STALE', 'FAILED',
    'DEAD_LETTERED')),
  delivery_count integer NOT NULL DEFAULT 1
    CONSTRAINT inbound_delivery_count_ck CHECK (delivery_count >= 1),
  -- e.g. `procedure:<id>` and the aggregate revision, or a Confluence page and its version.
  ordering_key text
    CONSTRAINT inbound_ordering_key_ck CHECK (length(ordering_key) BETWEEN 1 AND 200),
  ordering_revision bigint CONSTRAINT inbound_ordering_revision_ck CHECK (ordering_revision >= 0),
  source_occurred_at timestamptz,
  -- Forge events only: identifiers and compact metadata (S00 §7.5).
  payload jsonb CONSTRAINT inbound_payload_ck CHECK (
    jsonb_typeof(payload) = 'object' AND octet_length(payload::text) <= 65536),
  payload_hash text NOT NULL
    CONSTRAINT inbound_payload_hash_ck CHECK (payload_hash ~ '^sha256:[0-9a-f]{64}$'),
  correlation_id text NOT NULL
    CONSTRAINT inbound_correlation_ck CHECK (correlation_id ~ '^cor_[0-7][0-9A-HJKMNP-TV-Z]{25}$'),
  data_origin text NOT NULL DEFAULT 'LIVE'
    CONSTRAINT inbound_data_origin_ck CHECK (data_origin IN ('LIVE', 'SYNTHETIC', 'SANDBOX', 'RETROSPECTIVE')),
  received_at timestamptz NOT NULL DEFAULT now(),
  processed_at timestamptz,
  last_error_code text
    CONSTRAINT inbound_last_error_code_ck CHECK (last_error_code ~ '^[A-Za-z0-9_.:-]{1,64}$'),
  -- dead_letter_items.id (T02-035); no foreign key, the lifecycles are separate.
  dlq_item_id text
    CONSTRAINT inbound_dlq_item_ck CHECK (dlq_item_id ~ '^dlq_[0-7][0-9A-HJKMNP-TV-Z]{25}$'),
  revision bigint NOT NULL DEFAULT 1 CONSTRAINT inbound_revision_ck CHECK (revision >= 1),
  CONSTRAINT inbound_events_pk PRIMARY KEY (id),
  CONSTRAINT inbound_dedupe_uq UNIQUE (tenant_id, source, consumer_key, dedupe_key),
  CONSTRAINT inbound_ordering_ck CHECK ((ordering_key IS NULL) = (ordering_revision IS NULL)),
  -- `processed_at` dates exactly the settled rows, which the purge ages out.
  CONSTRAINT inbound_settled_ck CHECK (
    (status IN ('PROCESSED', 'IGNORED_DUPLICATE', 'IGNORED_STALE')) = (processed_at IS NOT NULL))
);

-- The last processed revision per consumer and ordering key (REVISION_MONOTONIC).
CREATE INDEX IF NOT EXISTS inbound_ordering_idx
  ON kernel.inbound_events (tenant_id, consumer_key, ordering_key, ordering_revision DESC)
  WHERE status = 'PROCESSED';
CREATE INDEX IF NOT EXISTS inbound_purge_idx
  ON kernel.inbound_events (processed_at)
  WHERE status IN ('PROCESSED', 'IGNORED_DUPLICATE', 'IGNORED_STALE');

SELECT kernel.apply_kernel_table('kernel.inbound_events');
SELECT kernel.apply_mutable('kernel.inbound_events');
-- What a receipt says never changes: pos_app updates the processing columns only, and the trigger
-- holds every role to them.
REVOKE UPDATE ON kernel.inbound_events FROM pos_app;
GRANT UPDATE (status, delivery_count, processed_at, last_error_code, dlq_item_id, revision)
  ON kernel.inbound_events TO pos_app;
SELECT kernel.ensure_trigger('kernel.inbound_events', 'pos_status_only',
  'BEFORE UPDATE ON $table FOR EACH ROW EXECUTE FUNCTION kernel.reject_non_status_update('
  || '''status'', ''delivery_count'', ''processed_at'', ''last_error_code'', ''dlq_item_id'', '
  || '''revision'')');
-- The 30-day purge (S02-DR-098, T02-036) runs as pos_kernel.
GRANT SELECT, DELETE ON kernel.inbound_events TO pos_kernel;
