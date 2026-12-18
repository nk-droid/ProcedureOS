import { EventSizeError, canonicalize } from '@procedureos/contracts';
import type {
  CorrelationId,
  EventRegistry,
  IdGenerator,
  OutboxEventInput,
  OutboxWriter,
  PrefixedId,
  TenantId,
  Tx,
} from '@procedureos/contracts';
import { txClient, txContext, txTenant } from '../db/tx.js';
import { KernelInvariantError } from '../errors/invariant.js';

export type OutboxWriterOptions = {
  readonly ids: IdGenerator;
  /** Every event a module may emit, by `type@schemaVersion` (S02-DR-101). */
  readonly events: EventRegistry;
};

type EventId = PrefixedId<'obx'>;

const COLUMNS = [
  'id',
  'tenant_id',
  'event_type',
  'schema_version',
  'aggregate_type',
  'aggregate_id',
  'aggregate_revision',
  'partition_key',
  'occurred_at',
  'correlation_id',
  'causation_id',
  'data_origin',
  'envelope',
  'envelope_bytes',
] as const;

type Row = Record<(typeof COLUMNS)[number], unknown> & { readonly id: EventId };

/** Rows per statement: 14 parameters each keeps a batch far below PostgreSQL's 65,535. */
const CHUNK = 500;

/**
 * `OutboxWriter` over `kernel.outbox_events` (S02-DR-080). Each event is built with its registered
 * definition, so the stored envelope is strict, typed and within the definition's size limit; it
 * is inserted `PENDING` in the caller's transaction and the statement trigger notifies the
 * publisher at commit. Unknown types (E-08), a foreign tenant (E-07), invalid data and oversize
 * events are code defects: they throw before anything is inserted.
 */
export class KernelOutboxWriter implements OutboxWriter {
  readonly #options: OutboxWriterOptions;

  constructor(options: OutboxWriterOptions) {
    this.#options = options;
  }

  async enqueue(tx: Tx, event: OutboxEventInput): Promise<EventId> {
    const [id] = await this.enqueueMany(tx, [event]);
    if (id === undefined) throw new KernelInvariantError('outbox.no_id', 'no event was enqueued');
    return id;
  }

  /** Several events of one command, in order, with one statement per 500 events. */
  async enqueueMany(tx: Tx, events: readonly OutboxEventInput[]): Promise<EventId[]> {
    if (events.length === 0) return [];
    const tenantId = txTenant(tx);
    const context = txContext(tx);
    if (context === undefined) {
      throw new KernelInvariantError('outbox.no_context', 'events need a request transaction');
    }
    // A sample tenant holds no live data (judge path A1): its events are synthetic.
    const sample = 'workspace' in context && context.workspace === 'SAMPLE';
    const rows = events.map((event) =>
      this.#row(
        tenantId,
        context.correlationId,
        context.causationId ?? null,
        sample && (event.dataOrigin ?? 'LIVE') === 'LIVE'
          ? { ...event, dataOrigin: 'SYNTHETIC' }
          : event,
      ),
    );
    for (let start = 0; start < rows.length; start += CHUNK) {
      const chunk = rows.slice(start, start + CHUNK);
      const params: unknown[] = [];
      const tuples = chunk.map((row) => {
        const placeholders = COLUMNS.map((column) => {
          params.push(row[column]);
          return `$${String(params.length)}`;
        });
        return `(${placeholders.join(', ')})`;
      });
      await txClient(tx).query(
        `INSERT INTO kernel.outbox_events (${COLUMNS.join(', ')}) VALUES ${tuples.join(', ')}`,
        params,
      );
    }
    return rows.map((row) => row.id);
  }

  #row(
    tenantId: TenantId,
    correlationId: CorrelationId,
    causationId: string | null,
    event: OutboxEventInput,
  ): Row {
    const key = `${event.eventType}@${String(event.schemaVersion)}`;
    if (event.tenantId !== undefined && event.tenantId !== tenantId) {
      throw new KernelInvariantError(
        'outbox.tenant_mismatch',
        `${key} names a tenant other than the transaction's`,
      );
    }
    const definition = this.#options.events.get(key);
    if (definition === undefined) {
      throw new KernelInvariantError('outbox.unknown_event', `${key} is not a registered event`);
    }
    const eventId = this.#options.ids.nextAt('obx', event.occurredAt);
    const dataOrigin = event.dataOrigin ?? 'LIVE';
    let envelope: string;
    try {
      envelope = canonicalize(
        definition.build({
          eventId,
          tenantId,
          aggregate: event.aggregate,
          occurredAt: event.occurredAt,
          correlationId,
          causationId,
          dataOrigin,
          ...(event.namespace === undefined ? {} : { namespace: event.namespace }),
          data: event.data,
        }),
      );
    } catch (error) {
      const tooLarge = error instanceof EventSizeError;
      throw new KernelInvariantError(
        tooLarge ? 'outbox.event_too_large' : 'outbox.invalid_event',
        tooLarge ? error.message : `${key} does not match its definition`,
        { cause: error },
      );
    }
    return {
      id: eventId,
      tenant_id: tenantId,
      event_type: event.eventType,
      schema_version: String(event.schemaVersion),
      aggregate_type: event.aggregate.type,
      aggregate_id: event.aggregate.id,
      aggregate_revision: event.aggregate.revision,
      partition_key: event.partitionKey ?? `${event.aggregate.type}:${event.aggregate.id}`,
      occurred_at: event.occurredAt,
      correlation_id: correlationId,
      causation_id: causationId,
      data_origin: dataOrigin,
      envelope,
      envelope_bytes: Buffer.byteLength(envelope, 'utf8'),
    };
  }
}
