import { DEAD_LETTER_ITEM_AGGREGATE, formatInstant } from '@procedureos/contracts';
import type {
  Clock,
  CorrelationId,
  DataOrigin,
  DeadLetterErrorClass,
  DeadLetterItemView,
  DeadLetterSourceKind,
  DeadLetterStatus,
  IdGenerator,
  Instant,
  PrefixedId,
  TenantId,
  Tx,
} from '@procedureos/contracts';
import { tableAggregateLock } from '../db/aggregate-locks.js';
import { txClient, txPool, txTenant } from '../db/tx.js';
import { KernelInvariantError } from '../errors/invariant.js';
import type { OutboxDeadLetterItem, OutboxDeadLetterSink } from '../outbox/publisher.js';
import type { ListPage } from '../query/define-query.js';
import { keysetSql } from '../query/keyset.js';
import type { DeadLetterItem } from './define-task.js';
import type { KernelJobScheduler, PreparedJob } from './scheduler.js';
import type { DeadLetterRecord, DeadLetterSink, ResolvedDeadLetter } from './task-wrapper.js';

/**
 * Dead-letter items, `kernel.dead_letter_items` (S02 design §3.5, §5.10; S02-DR-094, ADM-007,
 * INT-009). Work the kernel gave up on is parked here: the task wrapper records jobs and event
 * deliveries (and, through a task's `deadLetterItem`, the processing of inbound events), the outbox
 * publisher records fan-outs. Each item then moves through
 *
 * | From | Event | To |
 * | --- | --- | --- |
 * | — | dead-lettered | `OPEN` |
 * | `OPEN` | replay: the work is enqueued again as `replay:<dlqId>:<n>` | `REPLAYING` |
 * | `REPLAYING` | the replayed job succeeds, or the fan-out is published | `RESOLVED` |
 * | `REPLAYING` | the replay is dead-lettered again: the same item is updated | `OPEN` |
 * | `OPEN` | discard, with a reason | `DISCARDED` |
 *
 * Replay jobs carry `__pos.dlqId`, which links their outcome back to the item. Tenant items are
 * replayed and discarded by tenant admins (`replayDeadLetterItem`, `discardDeadLetterItem`) in
 * tenant transactions, platform items by operators (`pos-ops dlq`, {@link PlatformDeadLetters}) in
 * kernel transactions. Every statement repeats the tenant predicate RLS enforces (S02-DR-054).
 */

/** Locks a tenant's item by ID for S11 (`expected: [{ aggregate: 'dead_letter_item', … }]`). */
export const deadLetterItemLock = tableAggregateLock({
  aggregate: DEAD_LETTER_ITEM_AGGREGATE,
  table: 'kernel.dead_letter_items',
});

/** The task of `OUTBOX_FANOUT` items: the publisher. */
export const OUTBOX_FANOUT_TASK = 'outbox.publish';

/** `job:<jobKey>`: who resolved an item when its replay succeeded. */
export const resolvedByJob = (jobKey: string): string => `job:${jobKey}`;

/** `ops:<operator>`: an operator's change through `pos-ops`. */
export const resolvedByOperator = (operator: string): string => `ops:${operator}`;

/** The job key of the n-th replay of an item (S02 design §5.10). */
export const replayJobKey = (dlqId: PrefixedId<'dlq'>, n: number): string =>
  `replay:${dlqId}:${String(n)}`;

/** `last_error_code` of `kernel.inbound_events` is shorter than the item's. */
const INBOUND_ERROR_CODE_MAX = 64;

const RETURNING =
  'RETURNING id, tenant_id, revision::text AS revision, correlation_id, data_origin';

const INSERT = `
  INSERT INTO kernel.dead_letter_items
    (id, tenant_id, source_kind, task, consumer_key, job_key, outbox_event_id, inbound_event_id,
     original_payload, attempts, first_failed_at, last_failed_at, last_error_code,
     last_error_class, error_fingerprint, correlation_id, data_origin, created_at, updated_at)
  VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9::jsonb, $10, $11, $12, $13, $14, $15, $16, $17, $18,
          $18)
  ${RETURNING}`;

/** A replay that failed again: the latest failure on the same item, which opens again. */
const REOPEN = `
  UPDATE kernel.dead_letter_items
     SET status = 'OPEN', attempts = $3, last_failed_at = $4, last_error_code = $5,
         last_error_class = $6, error_fingerprint = $7, revision = revision + 1, updated_at = $8
   WHERE id = $1 AND tenant_id IS NOT DISTINCT FROM $2 AND status = 'REPLAYING'
  ${RETURNING}`;

const REOPEN_FANOUT = `
  UPDATE kernel.dead_letter_items
     SET status = 'OPEN', attempts = $3, last_failed_at = $4, last_error_code = $5,
         last_error_class = $6, error_fingerprint = $7, revision = revision + 1, updated_at = $8
   WHERE outbox_event_id = $1 AND tenant_id = $2 AND source_kind = 'OUTBOX_FANOUT'
     AND status = 'REPLAYING'
  ${RETURNING}`;

/**
 * An item an earlier run of the job recorded for this logical attempt: same task, job key,
 * correlation and attempt (S02-DR-093). Whatever happened to it since (replayed, discarded), it
 * is the job's item.
 */
const FIND_RECORDED = `
  SELECT id, revision::text AS revision FROM kernel.dead_letter_items
   WHERE tenant_id IS NOT DISTINCT FROM $1 AND task = $2 AND job_key = $3 AND correlation_id = $4
     AND attempts = $5
   ORDER BY created_at DESC, id DESC
   LIMIT 1`;

/**
 * The replayed item, once the replay's outcome is recorded: no longer waiting on replay $3
 * (`REPLAYING` with that count). `$3` is null when the job key does not name the replay.
 */
const FIND_REOPENED = `
  SELECT id, revision::text AS revision FROM kernel.dead_letter_items
   WHERE id = $1 AND tenant_id IS NOT DISTINCT FROM $2
     AND NOT (status = 'REPLAYING' AND ($3::integer IS NULL OR replay_count = $3::integer))`;

const RESOLVE = `
  UPDATE kernel.dead_letter_items
     SET status = 'RESOLVED', resolved_at = $3, resolved_by = $4, revision = revision + 1,
         updated_at = $3
   WHERE id = $1 AND tenant_id IS NOT DISTINCT FROM $2 AND status = 'REPLAYING'
  ${RETURNING}`;

const RESOLVE_PUBLISHED = `
  UPDATE kernel.dead_letter_items
     SET status = 'RESOLVED', resolved_at = $2, resolved_by = $3, revision = revision + 1,
         updated_at = $2
   WHERE outbox_event_id = ANY ($1::text[]) AND source_kind = 'OUTBOX_FANOUT'
     AND status = 'REPLAYING'
  ${RETURNING}`;

const MARK_INBOUND_DEAD_LETTERED = `
  UPDATE kernel.inbound_events
     SET status = 'DEAD_LETTERED', dlq_item_id = $3, last_error_code = $4, revision = revision + 1
   WHERE id = $1 AND tenant_id = $2 AND status IN ('RECEIVED', 'PROCESSING', 'FAILED')`;

const REOPEN_INBOUND = `
  UPDATE kernel.inbound_events SET status = 'RECEIVED', revision = revision + 1
   WHERE id = $1 AND tenant_id = $2 AND status = 'DEAD_LETTERED'`;

type ChangedRow = {
  id: PrefixedId<'dlq'>;
  tenant_id: TenantId | null;
  revision: string;
  correlation_id: CorrelationId;
  data_origin: DataOrigin;
};

type RecordedRow = Pick<ChangedRow, 'id' | 'revision'>;

const resolvedOf = (row: ChangedRow): ResolvedDeadLetter => ({
  dlqId: row.id,
  tenantId: row.tenant_id,
  revision: Number(row.revision),
  correlationId: row.correlation_id,
  dataOrigin: row.data_origin,
});

export type DeadLetterStoreOptions = {
  readonly ids: IdGenerator;
  readonly clock: Clock;
};

/**
 * Records and resolves items for the task wrapper ({@link DeadLetterSink}) and the outbox
 * publisher ({@link OutboxDeadLetterSink}), in their transactions: a job's tenant transaction, or
 * a kernel transaction for platform jobs and the publisher.
 */
export class DeadLetterStore implements DeadLetterSink, OutboxDeadLetterSink {
  readonly #ids: IdGenerator;
  readonly #clock: Clock;

  constructor(options: DeadLetterStoreOptions) {
    this.#ids = options.ids;
    this.#clock = options.clock;
  }

  /**
   * A new `OPEN` item, or, for a replay (`item.replayOf`) still `REPLAYING`, the same item opened
   * again with the latest failure. An `INBOUND_EVENT` item also marks its ledger row
   * `DEAD_LETTERED`.
   */
  async deadLetter(tx: Tx, item: DeadLetterItem): Promise<DeadLetterRecord> {
    const now = this.#clock.now();
    const client = txClient(tx);
    let record: DeadLetterRecord | undefined;
    if (item.replayOf !== undefined) {
      const { rows } = await client.query<ChangedRow>(REOPEN, [
        item.replayOf,
        item.tenantId,
        ...failureOf(item),
        now,
      ]);
      const row = rows[0];
      if (row !== undefined) {
        record = { dlqId: row.id, revision: Number(row.revision), reopened: true };
      }
    }
    if (record === undefined) {
      const dlqId = this.#ids.next('dlq');
      const sources = sourcesOf(item);
      await client.query(INSERT, [
        dlqId,
        item.tenantId,
        item.sourceKind,
        item.task,
        sources.consumerKey,
        item.jobKey,
        sources.outboxEventId,
        sources.inboundEventId,
        JSON.stringify(item.payload ?? null),
        item.attempts,
        item.firstFailedAt,
        item.lastFailedAt,
        item.lastErrorCode,
        item.lastErrorClass,
        item.errorFingerprint,
        item.correlationId,
        item.dataOrigin ?? 'LIVE',
        now,
      ]);
      record = { dlqId, revision: 1, reopened: false };
    }
    if (item.sourceKind === 'INBOUND_EVENT') {
      if (item.tenantId === null) {
        throw new KernelInvariantError('dlq.inbound_platform', 'inbound events have a tenant');
      }
      await client.query(MARK_INBOUND_DEAD_LETTERED, [
        item.inboundEventId,
        item.tenantId,
        record.dlqId,
        item.lastErrorCode.slice(0, INBOUND_ERROR_CODE_MAX),
      ]);
    }
    return record;
  }

  /**
   * The record an earlier run of `item`'s job left before its worker died (S02-DR-093): for a
   * replay, the replayed item once that replay's failure reopened it; otherwise the item of the
   * same task, job key, correlation and attempt. `null` when nothing was recorded.
   */
  async findRecorded(tx: Tx, item: DeadLetterItem): Promise<DeadLetterRecord | null> {
    const client = txClient(tx);
    if (item.replayOf !== undefined) {
      const { rows } = await client.query<RecordedRow>(FIND_REOPENED, [
        item.replayOf,
        item.tenantId,
        replayNumber(item.jobKey, item.replayOf),
      ]);
      const row = rows[0];
      return row === undefined
        ? null
        : { dlqId: row.id, revision: Number(row.revision), reopened: true };
    }
    const { rows } = await client.query<RecordedRow>(FIND_RECORDED, [
      item.tenantId,
      item.task,
      item.jobKey,
      item.correlationId,
      item.attempts,
    ]);
    const row = rows[0];
    return row === undefined
      ? null
      : { dlqId: row.id, revision: Number(row.revision), reopened: false };
  }

  /**
   * An `OUTBOX_FANOUT` item for a row the publisher dead-lettered, or the item of a replayed row,
   * opened again (one live item per row).
   */
  async deadLetterEvent(tx: Tx, item: OutboxDeadLetterItem): Promise<DeadLetterRecord> {
    const now = this.#clock.now();
    const client = txClient(tx);
    const failure = [
      item.attempts,
      item.lastFailedAt,
      item.lastErrorCode,
      item.lastErrorClass,
      item.errorFingerprint,
    ];
    const { rows } = await client.query<ChangedRow>(REOPEN_FANOUT, [
      item.outboxEventId,
      item.tenantId,
      ...failure,
      now,
    ]);
    const reopened = rows[0];
    if (reopened !== undefined) {
      return { dlqId: reopened.id, revision: Number(reopened.revision), reopened: true };
    }
    const dlqId = this.#ids.next('dlq');
    const payload = {
      outboxEventId: item.outboxEventId,
      eventType: item.eventType,
      schemaVersion: item.schemaVersion,
      consumerKeys: item.consumerKeys,
    };
    await client.query(INSERT, [
      dlqId,
      item.tenantId,
      'OUTBOX_FANOUT',
      OUTBOX_FANOUT_TASK,
      null,
      null,
      item.outboxEventId,
      null,
      JSON.stringify(payload),
      item.attempts,
      // The publisher keeps no first failure; the row's attempts tell how many there were.
      item.lastFailedAt,
      item.lastFailedAt,
      item.lastErrorCode,
      item.lastErrorClass,
      item.errorFingerprint,
      item.correlationId,
      item.dataOrigin,
      now,
    ]);
    return { dlqId, revision: 1, reopened: false };
  }

  /** `REPLAYING` → `RESOLVED` once the replay job succeeded; `null` if the item is not replaying. */
  async resolveReplay(
    tx: Tx,
    dlqId: PrefixedId<'dlq'>,
    tenantId: TenantId | null,
    resolvedBy: string,
  ): Promise<ResolvedDeadLetter | null> {
    const { rows } = await txClient(tx).query<ChangedRow>(RESOLVE, [
      dlqId,
      tenantId,
      this.#clock.now(),
      resolvedBy,
    ]);
    const row = rows[0];
    return row === undefined ? null : resolvedOf(row);
  }

  /** Resolves the replayed `OUTBOX_FANOUT` items of rows the publisher just published. */
  async resolvePublished(
    tx: Tx,
    eventIds: readonly PrefixedId<'obx'>[],
    resolvedBy: string,
  ): Promise<readonly ResolvedDeadLetter[]> {
    if (eventIds.length === 0) return [];
    const { rows } = await txClient(tx).query<ChangedRow>(RESOLVE_PUBLISHED, [
      [...eventIds],
      this.#clock.now(),
      resolvedBy,
    ]);
    return rows.map(resolvedOf);
  }
}

/** `n` of the replay job key `replay:<dlqId>:<n>`; `null` for any other key. */
function replayNumber(jobKey: string, dlqId: PrefixedId<'dlq'>): number | null {
  const prefix = `replay:${dlqId}:`;
  if (!jobKey.startsWith(prefix)) return null;
  const n = Number(jobKey.slice(prefix.length));
  return Number.isInteger(n) && n >= 1 ? n : null;
}

/** `attempts`, `last_failed_at`, `last_error_code`, `last_error_class`, `error_fingerprint`. */
function failureOf(item: DeadLetterItem): unknown[] {
  return [
    item.attempts,
    item.lastFailedAt,
    item.lastErrorCode,
    item.lastErrorClass,
    item.errorFingerprint,
  ];
}

function sourcesOf(item: DeadLetterItem): {
  consumerKey: string | null;
  outboxEventId: PrefixedId<'obx'> | null;
  inboundEventId: PrefixedId<'ibe'> | null;
} {
  switch (item.sourceKind) {
    case 'JOB':
      return { consumerKey: null, outboxEventId: null, inboundEventId: null };
    case 'EVENT_DELIVERY':
      return {
        consumerKey: item.consumerKey,
        outboxEventId: item.outboxEventId,
        inboundEventId: null,
      };
    case 'INBOUND_EVENT':
      return { consumerKey: null, outboxEventId: null, inboundEventId: item.inboundEventId };
  }
}

/** An item as stored, with what a replay needs. */
export type StoredDeadLetterItem = DeadLetterItemView & {
  readonly tenantId: TenantId | null;
  /** CONFIDENTIAL (§3.10): never logged, never listed. */
  readonly originalPayload: unknown;
};

/** The columns of an item without `original_payload`, for listings ({@link deadLetterView}). */
export const DEAD_LETTER_VIEW_COLUMNS = `
  id, tenant_id, source_kind, task, consumer_key, job_key, outbox_event_id, inbound_event_id,
  attempts, first_failed_at, last_failed_at, last_error_code, last_error_class, error_fingerprint,
  status, replay_count, resolution_note, resolved_by, resolved_at, correlation_id, data_origin,
  revision::text AS revision, created_at, updated_at`;

const ITEM_COLUMNS = `${DEAD_LETTER_VIEW_COLUMNS}, original_payload`;

export type DeadLetterRow = {
  id: PrefixedId<'dlq'>;
  tenant_id: TenantId | null;
  source_kind: DeadLetterSourceKind;
  task: string;
  consumer_key: string | null;
  job_key: string | null;
  outbox_event_id: PrefixedId<'obx'> | null;
  inbound_event_id: PrefixedId<'ibe'> | null;
  original_payload?: unknown;
  attempts: number;
  first_failed_at: Date;
  last_failed_at: Date;
  last_error_code: string;
  last_error_class: DeadLetterErrorClass;
  error_fingerprint: string;
  status: DeadLetterStatus;
  replay_count: number;
  resolution_note: string | null;
  resolved_by: string | null;
  resolved_at: Date | null;
  correlation_id: CorrelationId;
  data_origin: DataOrigin;
  revision: string;
  created_at: Date;
  updated_at: Date;
};

/** The view of a row selected with {@link DEAD_LETTER_VIEW_COLUMNS}. */
export function deadLetterView(row: DeadLetterRow): DeadLetterItemView {
  return {
    id: row.id,
    sourceKind: row.source_kind,
    task: row.task,
    ...(row.consumer_key === null ? {} : { consumerKey: row.consumer_key }),
    ...(row.job_key === null ? {} : { jobKey: row.job_key }),
    ...(row.outbox_event_id === null ? {} : { outboxEventId: row.outbox_event_id }),
    ...(row.inbound_event_id === null ? {} : { inboundEventId: row.inbound_event_id }),
    attempts: row.attempts,
    firstFailedAt: formatInstant(row.first_failed_at),
    lastFailedAt: formatInstant(row.last_failed_at),
    lastErrorCode: row.last_error_code,
    lastErrorClass: row.last_error_class,
    errorFingerprint: row.error_fingerprint,
    status: row.status,
    replayCount: row.replay_count,
    ...(row.resolution_note === null ? {} : { resolutionNote: row.resolution_note }),
    ...(row.resolved_by === null ? {} : { resolvedBy: row.resolved_by }),
    ...(row.resolved_at === null ? {} : { resolvedAt: formatInstant(row.resolved_at) }),
    correlationId: row.correlation_id,
    dataOrigin: row.data_origin,
    revision: Number(row.revision),
    createdAt: formatInstant(row.created_at),
    updatedAt: formatInstant(row.updated_at),
  };
}

/** What `listDeadLetterItems` filters by. */
export type DeadLetterFilter = {
  readonly status?: DeadLetterStatus | undefined;
  readonly sourceKind?: DeadLetterSourceKind | undefined;
  readonly task?: string | undefined;
};

/**
 * One page of the transaction tenant's items, newest first (`created_at`, then `id`), without
 * their payloads (`listDeadLetterItems`).
 */
export async function listDeadLetterItems(
  tx: Tx,
  filter: DeadLetterFilter,
  page: ListPage,
): Promise<DeadLetterItemView[]> {
  const keyset = keysetSql(page, ['created_at', 'id'], 5);
  const limit = `$${String(5 + keyset.params.length)}`;
  const { rows } = await txClient(tx).query<DeadLetterRow>(
    `SELECT ${DEAD_LETTER_VIEW_COLUMNS} FROM kernel.dead_letter_items
      WHERE tenant_id = $1 AND ($2::text IS NULL OR status = $2)
        AND ($3::text IS NULL OR source_kind = $3) AND ($4::text IS NULL OR task = $4)
        ${keyset.where === null ? '' : `AND ${keyset.where}`}
      ORDER BY ${keyset.orderBy}
      LIMIT ${limit}`,
    [
      txTenant(tx),
      filter.status ?? null,
      filter.sourceKind ?? null,
      filter.task ?? null,
      ...keyset.params,
      page.fetch,
    ],
  );
  return rows.map(deadLetterView);
}

/**
 * The item `dlqId`, locked `FOR UPDATE` for the rest of the transaction: the transaction tenant's
 * in a tenant transaction, a platform item in a kernel transaction. `null` when there is none, so
 * a platform item is never found from a tenant command and a tenant's never from the ops CLI.
 */
export async function lockDeadLetterItem(
  tx: Tx,
  dlqId: string,
): Promise<StoredDeadLetterItem | null> {
  const platform = txPool(tx) === 'kernel';
  const { rows } = await txClient(tx).query<DeadLetterRow>(
    platform
      ? `SELECT ${ITEM_COLUMNS} FROM kernel.dead_letter_items
          WHERE id = $1 AND tenant_id IS NULL FOR UPDATE`
      : `SELECT ${ITEM_COLUMNS} FROM kernel.dead_letter_items
          WHERE id = $1 AND tenant_id = $2 FOR UPDATE`,
    platform ? [dlqId] : [dlqId, txTenant(tx)],
  );
  const row = rows[0];
  if (row === undefined) return null;
  return { ...deadLetterView(row), tenantId: row.tenant_id, originalPayload: row.original_payload };
}

/**
 * Why an item cannot be replayed or discarded: it is not `OPEN`; its task is not registered here;
 * its payload no longer fits the task; the dead-lettered outbox or inbound row is gone.
 */
export type DeadLetterRefusal =
  'DLQ_NOT_OPEN' | 'DLQ_TASK_UNKNOWN' | 'DLQ_PAYLOAD_INVALID' | 'DLQ_SOURCE_GONE';

export type DeadLetterChangeResult =
  | {
      readonly ok: true;
      readonly dlqId: PrefixedId<'dlq'>;
      readonly status: Extract<DeadLetterStatus, 'REPLAYING' | 'DISCARDED'>;
      readonly revision: number;
      /** The replay's job key; absent for fan-outs and discards. */
      readonly jobKey?: string;
    }
  | { readonly ok: false; readonly reason: DeadLetterRefusal };

export type ReplayOptions = {
  readonly scheduler: Pick<KernelJobScheduler, 'prepare' | 'schedule'>;
  readonly now: Instant;
};

const MARK_REPLAYING = `
  UPDATE kernel.dead_letter_items
     SET status = 'REPLAYING', replay_count = replay_count + 1, revision = revision + 1,
         updated_at = $3
   WHERE id = $1 AND revision = $2 AND status = 'OPEN'
  RETURNING revision::text AS revision`;

const MARK_DISCARDED = `
  UPDATE kernel.dead_letter_items
     SET status = 'DISCARDED', resolution_note = $3, resolved_by = $4, resolved_at = $5,
         revision = revision + 1, updated_at = $5
   WHERE id = $1 AND revision = $2 AND status = 'OPEN'
  RETURNING revision::text AS revision`;

/** The task payload a replay schedules: deliveries take their kept copy of the event. */
function replayPayload(item: StoredDeadLetterItem): unknown {
  if (item.sourceKind !== 'EVENT_DELIVERY') return item.originalPayload;
  const stored = item.originalPayload as { job?: unknown; envelope?: unknown } | null;
  const job = typeof stored?.job === 'object' && stored.job !== null ? stored.job : {};
  return stored?.envelope === undefined || stored.envelope === null
    ? { ...job }
    : { ...job, envelope: stored.envelope };
}

/**
 * `OPEN` → `REPLAYING` for `item`, locked in `tx` by {@link lockDeadLetterItem} (S02 design
 * §5.10). A fan-out puts its outbox row back in the publisher's queue; any other item enqueues
 * its task again as `replay:<dlqId>:<n>` with the task's own attempts, backoff and timeout, the
 * original correlation, caused by the item, carrying `__pos.dlqId`. An inbound event's ledger row
 * is received again so that its processor can claim it.
 */
export async function replayDeadLetterItem(
  tx: Tx,
  item: StoredDeadLetterItem,
  options: ReplayOptions,
): Promise<DeadLetterChangeResult> {
  if (item.status !== 'OPEN') return { ok: false, reason: 'DLQ_NOT_OPEN' };
  const client = txClient(tx);
  const n = item.replayCount + 1;
  let jobKey: string | undefined;
  if (item.sourceKind === 'OUTBOX_FANOUT') {
    const { rows } = await client.query<{ requeued: boolean }>(
      'SELECT kernel.requeue_outbox_event($1) AS requeued',
      [item.outboxEventId],
    );
    if (rows[0]?.requeued !== true) return { ok: false, reason: 'DLQ_SOURCE_GONE' };
  } else {
    jobKey = replayJobKey(item.id, n);
    let prepared: PreparedJob;
    try {
      prepared = options.scheduler.prepare({
        task: item.task,
        payload: replayPayload(item),
        ...(item.tenantId === null ? {} : { tenantId: item.tenantId }),
        jobKey,
      });
    } catch (error) {
      if (error instanceof KernelInvariantError && error.invariant === 'jobs.unknown_task') {
        return { ok: false, reason: 'DLQ_TASK_UNKNOWN' };
      }
      if (error instanceof KernelInvariantError)
        return { ok: false, reason: 'DLQ_PAYLOAD_INVALID' };
      throw error;
    }
    if (item.sourceKind === 'INBOUND_EVENT') {
      const reopened = await client.query(REOPEN_INBOUND, [item.inboundEventId, item.tenantId]);
      if (reopened.rowCount !== 1) return { ok: false, reason: 'DLQ_SOURCE_GONE' };
    }
    await options.scheduler.schedule(
      tx,
      { ...prepared, replayOf: item.id },
      { correlationId: item.correlationId, causationId: item.id },
    );
  }
  const { rows } = await client.query<{ revision: string }>(MARK_REPLAYING, [
    item.id,
    item.revision,
    options.now,
  ]);
  const row = rows[0];
  if (row === undefined) {
    throw new KernelInvariantError('dlq.replay_unlocked', `${item.id} changed while locked`);
  }
  return {
    ok: true,
    dlqId: item.id,
    status: 'REPLAYING',
    revision: Number(row.revision),
    ...(jobKey === undefined ? {} : { jobKey }),
  };
}

export type DiscardOptions = {
  /** 10 to 500 characters (`zDiscardReason`). */
  readonly reason: string;
  /** `user:<accountId>` or `ops:<operator>`. */
  readonly resolvedBy: string;
  readonly now: Instant;
};

/** `OPEN` → `DISCARDED` for `item`, locked in `tx` by {@link lockDeadLetterItem}. */
export async function discardDeadLetterItem(
  tx: Tx,
  item: StoredDeadLetterItem,
  options: DiscardOptions,
): Promise<DeadLetterChangeResult> {
  if (item.status !== 'OPEN') return { ok: false, reason: 'DLQ_NOT_OPEN' };
  const { rows } = await txClient(tx).query<{ revision: string }>(MARK_DISCARDED, [
    item.id,
    item.revision,
    options.reason,
    options.resolvedBy,
    options.now,
  ]);
  const row = rows[0];
  if (row === undefined) {
    throw new KernelInvariantError('dlq.discard_unlocked', `${item.id} changed while locked`);
  }
  return { ok: true, dlqId: item.id, status: 'DISCARDED', revision: Number(row.revision) };
}
