import type {
  CorrelationId,
  DataOrigin,
  IdGenerator,
  Instant,
  PrefixedId,
  Sha256,
  Tx,
} from '@procedureos/contracts';
import { txClient, txTenant } from '../db/tx.js';
import { KernelError } from '../errors/kernel-error.js';

/**
 * The inbound dedupe ledger, `kernel.inbound_events` (S02 design §3.3, DD-S02-04; S02-DR-083,
 * S02-DR-096, NFR-REL-003, INV-08). Every event a consumer receives is recorded once per
 * `(tenant, source, consumer, dedupe key)` in the transaction that processes it, so a redelivery
 * finds the row and is skipped; `REVISION_MONOTONIC` consumers look up the highest revision they
 * processed per ordering key. Internal deliveries use it through the delivery task; Forge ingress
 * (T02-038) records its receipts here too.
 */

export const INBOUND_SOURCES = ['FORGE_EVENT', 'INTERNAL_EVENT', 'RECONCILIATION'] as const;
export type InboundSource = (typeof INBOUND_SOURCES)[number];

export const INBOUND_STATUSES = [
  'RECEIVED',
  'PROCESSING',
  'PROCESSED',
  'IGNORED_DUPLICATE',
  'IGNORED_STALE',
  'FAILED',
  'DEAD_LETTERED',
] as const;
export type InboundStatus = (typeof INBOUND_STATUSES)[number];

/** Final statuses: they set `processed_at`, from which retention counts (S02-DR-098). */
export const SETTLED_INBOUND_STATUSES = [
  'PROCESSED',
  'IGNORED_DUPLICATE',
  'IGNORED_STALE',
] as const;
export type SettledInboundStatus = (typeof SETTLED_INBOUND_STATUSES)[number];

/** Days a settled row is kept (S02-DR-098). */
export const INBOUND_RETENTION_DAYS = 30;

/** Where an event sits in its source's order, e.g. an aggregate and its revision. */
export type InboundOrdering = {
  /** At most 200 characters, e.g. `procedure:prc_…`. */
  readonly key: string;
  readonly revision: number;
};

/** One receipt as recorded; the row's tenant is the transaction's. */
export type InboundReceipt = {
  readonly source: InboundSource;
  /** A consumer key, or `forge:<eventKind>`. */
  readonly consumerKey: string;
  /** Platform delivery ID, outbox event ID or `sha256:` payload hash; at most 200 characters. */
  readonly dedupeKey: string;
  /** Forge event kind or `eventType@schemaVersion`. */
  readonly eventKind: string;
  /** Default `RECEIVED`; a receipt processed in the same transaction starts `PROCESSING`. */
  readonly status?: Extract<InboundStatus, 'RECEIVED' | 'PROCESSING'>;
  readonly ordering?: InboundOrdering;
  readonly sourceOccurredAt?: Instant;
  /** Forge events only: identifiers and compact metadata, at most 64 KiB. */
  readonly payload?: Readonly<Record<string, unknown>>;
  readonly payloadHash: Sha256;
  readonly correlationId: CorrelationId;
  readonly dataOrigin?: DataOrigin;
};

/**
 * The outcome of recording a receipt: a new row, or the row an earlier delivery recorded, whose
 * `delivery_count` was just incremented.
 */
export type InboundClaim =
  | { readonly duplicate: false; readonly id: PrefixedId<'ibe'> }
  | {
      readonly duplicate: true;
      readonly id: PrefixedId<'ibe'>;
      readonly status: InboundStatus;
      readonly deliveryCount: number;
    };

/** A ledger row as a processor reads it ({@link InboundLedger.read}). */
export type InboundEvent = {
  readonly id: PrefixedId<'ibe'>;
  readonly source: InboundSource;
  readonly consumerKey: string;
  readonly dedupeKey: string;
  readonly eventKind: string;
  readonly status: InboundStatus;
  readonly deliveryCount: number;
  readonly ordering?: InboundOrdering;
  readonly sourceOccurredAt?: Instant;
  /** Forge events only. */
  readonly payload?: Readonly<Record<string, unknown>>;
  readonly payloadHash: Sha256;
  readonly correlationId: CorrelationId;
  readonly dataOrigin: DataOrigin;
  readonly receivedAt: Instant;
};

export type InboundLedgerOptions = {
  readonly ids: IdGenerator;
};

/** A conflicting row blocks the insert until its transaction ends, then counts the duplicate. */
const RECEIVE = `
  INSERT INTO kernel.inbound_events
         (id, tenant_id, source, consumer_key, dedupe_key, event_kind, status, ordering_key,
          ordering_revision, source_occurred_at, payload, payload_hash, correlation_id, data_origin)
  VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10::timestamptz, $11::jsonb, $12, $13, $14)
  ON CONFLICT (tenant_id, source, consumer_key, dedupe_key) DO NOTHING
  RETURNING id`;

const COUNT_DUPLICATE = `
  UPDATE kernel.inbound_events SET delivery_count = delivery_count + 1
   WHERE tenant_id = $1 AND source = $2 AND consumer_key = $3 AND dedupe_key = $4
  RETURNING id, status, delivery_count`;

/** Waits for other transactions on the same ordering key; released at commit or rollback. */
const LOCK_ORDERING = 'SELECT pg_advisory_xact_lock(hashtextextended($1, 0))';

const LAST_PROCESSED = `
  SELECT ordering_revision::text AS revision FROM kernel.inbound_events
   WHERE tenant_id = $1 AND consumer_key = $2 AND ordering_key = $3 AND status = 'PROCESSED'
   ORDER BY ordering_revision DESC
   LIMIT 1`;

const READ = `
  SELECT id, source, consumer_key, dedupe_key, event_kind, status, delivery_count, ordering_key,
         ordering_revision::text AS ordering_revision,
         to_char(source_occurred_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"')
           AS source_occurred_at,
         payload, payload_hash, correlation_id, data_origin,
         to_char(received_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') AS received_at
    FROM kernel.inbound_events
   WHERE id = $1 AND tenant_id = $2`;

const SETTLE = `
  UPDATE kernel.inbound_events
     SET status = $2, processed_at = now(), last_error_code = NULL, revision = revision + 1
   WHERE id = $1`;

export class InboundLedger {
  readonly #ids: IdGenerator;

  constructor(options: InboundLedgerOptions) {
    this.#ids = options.ids;
  }

  /**
   * Records `receipt` for the transaction's tenant with `INSERT … ON CONFLICT DO NOTHING`
   * (S02-DR-083). When an earlier delivery recorded it, nothing is inserted: that row's
   * `delivery_count` grows by one and it is returned as a duplicate. A concurrent delivery of the
   * same receipt waits here until the other transaction commits (a duplicate) or rolls back.
   */
  async receive(tx: Tx, receipt: InboundReceipt): Promise<InboundClaim> {
    const tenantId = txTenant(tx);
    const client = txClient(tx);
    const id = this.#ids.next('ibe');
    const inserted = await client.query<{ id: PrefixedId<'ibe'> }>(RECEIVE, [
      id,
      tenantId,
      receipt.source,
      receipt.consumerKey,
      receipt.dedupeKey,
      receipt.eventKind,
      receipt.status ?? 'RECEIVED',
      receipt.ordering?.key ?? null,
      receipt.ordering?.revision ?? null,
      receipt.sourceOccurredAt ?? null,
      receipt.payload === undefined ? null : JSON.stringify(receipt.payload),
      receipt.payloadHash,
      receipt.correlationId,
      receipt.dataOrigin ?? 'LIVE',
    ]);
    if (inserted.rows.length > 0) return { duplicate: false, id };
    const { rows } = await client.query<{
      id: PrefixedId<'ibe'>;
      status: InboundStatus;
      delivery_count: number;
    }>(COUNT_DUPLICATE, [tenantId, receipt.source, receipt.consumerKey, receipt.dedupeKey]);
    const existing = rows[0];
    if (existing === undefined) {
      // The conflicting row was purged in between; a later attempt records the receipt anew.
      throw new KernelError('DEPENDENCY_UNAVAILABLE', 'inbound receipt vanished during dedupe');
    }
    return {
      duplicate: true,
      id: existing.id,
      status: existing.status,
      deliveryCount: existing.delivery_count,
    };
  }

  /**
   * Serializes processing of one ordering key for one consumer in the transaction's tenant until
   * the transaction ends, so the last processed revision cannot change under the caller.
   */
  async lockOrdering(tx: Tx, consumerKey: string, orderingKey: string): Promise<void> {
    await txClient(tx).query(LOCK_ORDERING, [
      `inbound:${txTenant(tx)}:${consumerKey}:${orderingKey}`,
    ]);
  }

  /** The highest revision `consumerKey` processed for `orderingKey`; `null` before the first. */
  async lastProcessedRevision(
    tx: Tx,
    consumerKey: string,
    orderingKey: string,
  ): Promise<number | null> {
    const { rows } = await txClient(tx).query<{ revision: string }>(LAST_PROCESSED, [
      txTenant(tx),
      consumerKey,
      orderingKey,
    ]);
    const found = rows[0];
    return found === undefined ? null : Number(found.revision);
  }

  /**
   * The row `id` of the transaction's tenant, as a processor task reads the event it was handed
   * (Forge ingress, T02-038); `null` when the tenant has no such row (purged, or another tenant's).
   */
  async read(tx: Tx, id: PrefixedId<'ibe'>): Promise<InboundEvent | null> {
    const { rows } = await txClient(tx).query<{
      id: PrefixedId<'ibe'>;
      source: InboundSource;
      consumer_key: string;
      dedupe_key: string;
      event_kind: string;
      status: InboundStatus;
      delivery_count: number;
      ordering_key: string | null;
      ordering_revision: string | null;
      source_occurred_at: Instant | null;
      payload: Record<string, unknown> | null;
      payload_hash: Sha256;
      correlation_id: CorrelationId;
      data_origin: DataOrigin;
      received_at: Instant;
    }>(READ, [id, txTenant(tx)]);
    const row = rows[0];
    if (row === undefined) return null;
    return {
      id: row.id,
      source: row.source,
      consumerKey: row.consumer_key,
      dedupeKey: row.dedupe_key,
      eventKind: row.event_kind,
      status: row.status,
      deliveryCount: row.delivery_count,
      ...(row.ordering_key === null || row.ordering_revision === null
        ? {}
        : { ordering: { key: row.ordering_key, revision: Number(row.ordering_revision) } }),
      ...(row.source_occurred_at === null ? {} : { sourceOccurredAt: row.source_occurred_at }),
      ...(row.payload === null ? {} : { payload: row.payload }),
      payloadHash: row.payload_hash,
      correlationId: row.correlation_id,
      dataOrigin: row.data_origin,
      receivedAt: row.received_at,
    };
  }

  /** Settles a row: `PROCESSED` or `IGNORED_*`, dated now for retention (S02-DR-098). */
  async settle(tx: Tx, id: PrefixedId<'ibe'>, status: SettledInboundStatus): Promise<void> {
    await txClient(tx).query(SETTLE, [id, status]);
  }
}
