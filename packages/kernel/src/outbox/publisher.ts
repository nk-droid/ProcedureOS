import { performance } from 'node:perf_hooks';
import { DEAD_LETTER_ITEM_AGGREGATE, ERROR_CATALOG } from '@procedureos/contracts';
import type {
  Clock,
  CorrelationId,
  DataOrigin,
  ErrorCode,
  Instant,
  JobBackoff,
  PrefixedId,
  TenantId,
  Tx,
} from '@procedureos/contracts';
import type { KernelAuditWriter } from '../audit/writer.js';
import type { NotificationListener } from '../db/listen.js';
import { mapPgError } from '../db/pg-errors.js';
import type { PgErrorMapping } from '../db/pg-errors.js';
import { txClient, withKernelTx } from '../db/tx.js';
import type { Database } from '../db/tx.js';
import { KernelInvariantError } from '../errors/invariant.js';
import { retryDelayMs } from '../jobs/backoff.js';
import type { RandomSource } from '../jobs/backoff.js';
import type { JobErrorClass } from '../jobs/define-task.js';
import type { JobOrigin, KernelJobScheduler, PreparedJob } from '../jobs/scheduler.js';
import { errorFingerprint } from '../jobs/task-wrapper.js';
import type { DeadLetterRecord, ResolvedDeadLetter } from '../jobs/task-wrapper.js';
import { inSpan } from '../telemetry/tracing.js';
import { deliveryJob } from './subscriptions.js';
import type { Subscription, SubscriptionRegistry } from './subscriptions.js';

/**
 * The outbox publisher (S02 design §5.7; S02-DR-081, NFR-REL-003). One loop per worker instance
 * fans committed events out to delivery jobs: it wakes on `NOTIFY pos_outbox` and on a poll timer,
 * locks up to 100 due `PENDING` rows in `seq` order with `FOR UPDATE SKIP LOCKED`, adds one job per
 * matching subscription (`evt:<consumerKey>:<eventId>`, `preserve_run_at`) and marks the rows
 * `PUBLISHED`, all in one `pos_kernel` transaction. A crash before commit leaves the rows `PENDING`
 * and their jobs unwritten; publishers on other instances skip locked rows, and the job keys make a
 * second publication of a row add nothing. A row whose fan-out fails is retried with full-jitter
 * backoff and dead-lettered after 10 attempts. Delivery is at-least-once; the delivery task makes
 * effects exactly-once per consumer (T02-032).
 */

/** Notified once per inserting statement by `kernel.notify_outbox()` (S02-DR-080). */
export const OUTBOX_CHANNEL = 'pos_outbox';
/** `PUBLISHER_BATCH_SIZE` default (S02 design §9). */
export const DEFAULT_PUBLISHER_BATCH_SIZE = 100;
export const MAX_PUBLISHER_BATCH_SIZE = 1_000;
/** `PUBLISHER_POLL_MS` default: the poll bounds latency when a notification is missed. */
export const DEFAULT_PUBLISHER_POLL_MS = 1_000;
/** Pause after a batch failed as a whole, e.g. with the database unavailable (S02 design §7). */
export const DEFAULT_PUBLISHER_ERROR_RETRY_MS = 5_000;
/** Failed fan-outs of one row before it is dead-lettered (S02-DR-081). */
export const MAX_FANOUT_ATTEMPTS = 10;
/**
 * After the n-th failed fan-out a row waits `max(1 s, random(0, min(5 min, 1 s·2^(n−1))))`:
 * S02-DR-081's `fullJitter(1 s·2^n, 5 min)` with n counting earlier failures.
 */
export const FANOUT_BACKOFF: JobBackoff = Object.freeze({ baseMs: 1_000, capMs: 300_000 });
/** Worker readiness fails once the last committed batch is older than this (S02-DR-125). */
export const PUBLISHER_HEARTBEAT_MAX_AGE_MS = 30_000;
/** The `SYSTEM_JOB` principal of the publisher's audit rows. */
export const PUBLISHER_JOB_KEY = 'outbox.publish';
/** Longest wait between LISTEN reconnect attempts. */
export const MAX_LISTEN_RETRY_MS = 30_000;

/**
 * A fan-out that failed for the last time (S02-DR-081), stored as a `dead_letter_items` row of
 * kind `OUTBOX_FANOUT`; the outbox row itself stays `DEAD_LETTERED` until a replay resets it.
 */
export type OutboxDeadLetterItem = {
  readonly sourceKind: 'OUTBOX_FANOUT';
  readonly tenantId: TenantId;
  readonly outboxEventId: PrefixedId<'obx'>;
  readonly eventType: string;
  readonly schemaVersion: number;
  /** The consumers the event was to reach. */
  readonly consumerKeys: readonly string[];
  readonly attempts: number;
  readonly lastFailedAt: Instant;
  readonly lastErrorCode: ErrorCode;
  readonly lastErrorClass: Extract<JobErrorClass, 'TRANSIENT' | 'PERMANENT'>;
  /** `sha256:` of error name, code and top stack frame; never the message. */
  readonly errorFingerprint: string;
  readonly correlationId: CorrelationId;
  readonly dataOrigin: DataOrigin;
};

/** Where dead-lettered fan-outs go: `dead_letter_items` (`DeadLetterStore`). */
export type OutboxDeadLetterSink = {
  /**
   * Records `item` in `tx`, the publisher's kernel transaction, once the row is `DEAD_LETTERED`;
   * a row put back by a replay reopens its item. Throwing undoes the dead-lettering: the row stays
   * `PENDING` at its last attempt and is dead-lettered again after its next failure.
   */
  deadLetterEvent(tx: Tx, item: OutboxDeadLetterItem): Promise<DeadLetterRecord>;
  /**
   * Resolves the items of replayed rows the batch published, in its transaction (S02 design
   * §5.10). Throwing rolls the batch back.
   */
  resolvePublished(
    tx: Tx,
    eventIds: readonly PrefixedId<'obx'>[],
    resolvedBy: string,
  ): Promise<readonly ResolvedDeadLetter[]>;
};

/** A row published by a batch. */
export type PublishedEvent = {
  readonly eventId: PrefixedId<'obx'>;
  readonly eventType: string;
  readonly tenantId: TenantId;
  /** Delivery jobs added, one per matching subscription; 0 without subscribers (E-09). */
  readonly jobs: number;
  /** From the row's insert to its batch. */
  readonly lagMs: number;
};

export type FanoutOutcome = 'RETRY_SCHEDULED' | 'DEAD_LETTERED' | 'DEAD_LETTER_FAILED';

/** A row whose fan-out failed in a batch; its jobs were not added. */
export type FanoutFailure = {
  readonly eventId: PrefixedId<'obx'>;
  readonly eventType: string;
  readonly tenantId: TenantId;
  readonly correlationId: CorrelationId;
  /** Failed fan-outs of the row so far, this one included. */
  readonly attempts: number;
  readonly outcome: FanoutOutcome;
  readonly errorCode: ErrorCode;
  /** Set when the failure is a code defect. */
  readonly invariant?: string;
  /** `DEAD_LETTER_FAILED`: why the dead-letter hand-off failed. */
  readonly handoffErrorCode?: ErrorCode;
  /** Until the row is due again; absent once dead-lettered. */
  readonly retryDelayMs?: number;
};

/** A committed batch. */
export type PublishedBatch = {
  /** Rows the batch locked: published plus failed. */
  readonly selected: number;
  readonly published: readonly PublishedEvent[];
  readonly failures: readonly FanoutFailure[];
  /** A failed statement aborted the first try, so the batch was redone with a savepoint per row. */
  readonly isolated: boolean;
  readonly durationMs: number;
};

/** The PENDING rows, retries in backoff included (S02 design §8.2). */
export type OutboxBacklog = {
  readonly pending: number;
  /** Seconds since the oldest PENDING row was written; 0 with none. */
  readonly oldestAgeSeconds: number;
};

/** A batch rolled back as a whole: every row is as it was. The loop retries after a pause. */
export type PublisherBatchFailure = {
  readonly errorName: string;
  readonly code: ErrorCode;
  readonly invariant?: string;
};

export type PublisherListenerEvent =
  | { readonly type: 'listening'; readonly reconnected: boolean }
  | { readonly type: 'lost'; readonly errorName: string }
  | {
      readonly type: 'connect_failed';
      readonly attempt: number;
      readonly retryInMs: number;
      readonly errorName: string;
    };

/** Telemetry (S02 design §8): logs and metrics are the composition's choice. */
export type OutboxPublisherHooks = {
  /** After a batch that locked at least one row committed. */
  readonly onBatch?: (batch: PublishedBatch) => void;
  readonly onBatchFailed?: (failure: PublisherBatchFailure) => void;
  readonly onListener?: (event: PublisherListenerEvent) => void;
};

export type OutboxPublisherOptions = {
  readonly db: Database;
  /** Its task registry holds every subscription's delivery task. */
  readonly scheduler: KernelJobScheduler;
  /** Sealed. */
  readonly subscriptions: SubscriptionRegistry;
  readonly audit: KernelAuditWriter;
  readonly deadLetters: OutboxDeadLetterSink;
  readonly clock: Clock;
  /** Rows per batch; default 100, at most 1,000. */
  readonly batchSize?: number;
  readonly pollIntervalMs?: number;
  readonly errorRetryMs?: number;
  readonly hooks?: OutboxPublisherHooks;
  /** Jitter source; `Math.random` by default. */
  readonly random?: RandomSource;
  /** Wait before LISTEN reconnect attempt `attempt` (from 1); {@link listenRetryDelayMs} by default. */
  readonly listenRetryDelayMs?: (attempt: number) => number;
};

export type OutboxPublisherState = 'idle' | 'running' | 'stopping' | 'stopped';

/** Full jitter over 100 ms·2^attempt, at most {@link MAX_LISTEN_RETRY_MS}. */
export function listenRetryDelayMs(attempt: number, random: RandomSource = Math.random): number {
  return Math.floor(random() * Math.min(MAX_LISTEN_RETRY_MS, 100 * 2 ** attempt));
}

type PendingRow = {
  readonly id: PrefixedId<'obx'>;
  readonly tenant_id: TenantId;
  readonly event_type: string;
  readonly schema_version: string;
  readonly aggregate_type: string;
  readonly aggregate_id: string;
  /** `bigint` as text. */
  readonly aggregate_revision: string;
  readonly partition_key: string;
  readonly correlation_id: CorrelationId;
  readonly data_origin: DataOrigin;
  readonly attempts: number;
  /** Set once a fan-out of the row failed; a replayed row keeps it. */
  readonly last_error_code: string | null;
  readonly age_ms: number;
};

type BatchResult = Pick<PublishedBatch, 'selected' | 'published' | 'failures'>;

/** Due rows, oldest first; rows another publisher holds are skipped, never waited for. */
const SELECT_DUE = `
  SELECT id, tenant_id, event_type, schema_version, aggregate_type, aggregate_id,
         aggregate_revision::text AS aggregate_revision, partition_key, correlation_id,
         data_origin, attempts, last_error_code,
         (extract(epoch FROM clock_timestamp() - created_at) * 1000)::float8 AS age_ms
    FROM kernel.outbox_events
   WHERE status = 'PENDING' AND available_at <= now()
   ORDER BY seq
   LIMIT $1
     FOR UPDATE SKIP LOCKED`;

/** Both read `outbox_pending_idx`; the age comes from the lowest `seq`, never a scan. */
const SELECT_BACKLOG = `
  SELECT (SELECT count(*) FROM kernel.outbox_events WHERE status = 'PENDING')::integer AS pending,
         coalesce((SELECT extract(epoch FROM clock_timestamp() - created_at)
                     FROM kernel.outbox_events WHERE status = 'PENDING'
                    ORDER BY seq LIMIT 1), 0)::float8 AS oldest_age_seconds`;

const MARK_PUBLISHED = `
  UPDATE kernel.outbox_events SET status = 'PUBLISHED', published_at = now()
   WHERE id = ANY ($1::text[])`;

const SCHEDULE_RETRY = `
  UPDATE kernel.outbox_events
     SET attempts = $2, available_at = now() + $3::integer * interval '1 millisecond',
         last_error_code = $4
   WHERE id = $1`;

const MARK_DEAD_LETTERED = `
  UPDATE kernel.outbox_events SET status = 'DEAD_LETTERED', attempts = $2, last_error_code = $3
   WHERE id = $1`;

/** A statement failed in a batch without savepoints: the transaction is aborted and rolls back. */
class FanoutAborted extends Error {
  constructor(cause: unknown) {
    super('a fan-out aborted the batch', { cause });
    this.name = 'FanoutAborted';
  }
}

export class OutboxPublisher {
  readonly #options: OutboxPublisherOptions;
  readonly #batchSize: number;
  readonly #pollIntervalMs: number;
  readonly #errorRetryMs: number;
  #state: OutboxPublisherState = 'idle';
  #stopping: Promise<void> | undefined;
  #poll: NodeJS.Timeout | undefined;
  /** The drain in progress: batches run one at a time per publisher. */
  #draining: Promise<void> | undefined;
  /** A wake-up arrived during the drain: run another batch. */
  #again = false;
  /** After a failed batch, wake-ups are ignored until then (`performance.now()`). */
  #pausedUntil = 0;
  /** `performance.now()` of the last committed batch. */
  #heartbeat: number | undefined;
  #session: NotificationListener | undefined;
  #connecting: Promise<void> | undefined;
  #reconnect: NodeJS.Timeout | undefined;
  #listenFailures = 0;
  #listenedBefore = false;

  /**
   * Throws {@link KernelInvariantError} for an open subscription registry or an invalid setting,
   * and `SubscriptionDefinitionError` when a delivery task is missing from the scheduler's tasks.
   */
  constructor(options: OutboxPublisherOptions) {
    const batchSize = options.batchSize ?? DEFAULT_PUBLISHER_BATCH_SIZE;
    if (!Number.isInteger(batchSize) || batchSize < 1 || batchSize > MAX_PUBLISHER_BATCH_SIZE) {
      throw new KernelInvariantError(
        'outbox.invalid_batch_size',
        `batchSize must be an integer from 1 to ${String(MAX_PUBLISHER_BATCH_SIZE)}`,
      );
    }
    const pollIntervalMs = options.pollIntervalMs ?? DEFAULT_PUBLISHER_POLL_MS;
    const errorRetryMs = options.errorRetryMs ?? DEFAULT_PUBLISHER_ERROR_RETRY_MS;
    if (![pollIntervalMs, errorRetryMs].every((ms) => Number.isInteger(ms) && ms >= 1)) {
      throw new KernelInvariantError(
        'outbox.invalid_interval',
        'pollIntervalMs and errorRetryMs must be positive integers',
      );
    }
    if (!options.subscriptions.sealed) {
      throw new KernelInvariantError(
        'outbox.subscriptions_open',
        'seal the subscription registry first',
      );
    }
    options.subscriptions.checkTasks(options.scheduler.tasks);
    this.#options = options;
    this.#batchSize = batchSize;
    this.#pollIntervalMs = pollIntervalMs;
    this.#errorRetryMs = errorRetryMs;
  }

  get state(): OutboxPublisherState {
    return this.#state;
  }

  /** Whether a LISTEN session is open; without one the poll still publishes. */
  get listening(): boolean {
    return this.#session !== undefined;
  }

  /** Milliseconds since the last committed batch; `null` before the first (S02-DR-125). */
  heartbeatAgeMs(): number | null {
    return this.#heartbeat === undefined ? null : performance.now() - this.#heartbeat;
  }

  /** Reads the backlog of every tenant, for the gauges; independent of the loop's state. */
  async backlog(): Promise<OutboxBacklog> {
    const [row] = await withKernelTx(this.#options.db, async (tx) => {
      const { rows } = await txClient(tx).query<{
        readonly pending: number;
        readonly oldest_age_seconds: number;
      }>(SELECT_BACKLOG);
      return rows;
    });
    return { pending: row?.pending ?? 0, oldestAgeSeconds: row?.oldest_age_seconds ?? 0 };
  }

  /**
   * Starts publishing: listens on `pos_outbox` and polls every `pollIntervalMs`. Resolves after the
   * first LISTEN attempt, listening or not; a failed attempt is retried in the background while the
   * poll publishes. Callable once.
   */
  async start(): Promise<void> {
    if (this.#state !== 'idle') {
      throw new KernelInvariantError('outbox.publisher_restarted', 'a publisher starts once');
    }
    this.#state = 'running';
    this.#poll = setInterval(() => {
      this.#wake();
    }, this.#pollIntervalMs);
    // Shutdown calls stop(); the timer alone never keeps the process alive.
    this.#poll.unref();
    this.#connecting = this.#connect();
    await this.#connecting;
    this.#wake();
  }

  /**
   * Stops polling and listening, then waits for the batch in progress to commit or roll back
   * (S02-DR-092). Idempotent.
   */
  stop(): Promise<void> {
    this.#stopping ??= this.#stop();
    return this.#stopping;
  }

  /**
   * Publishes one batch now. Rejects when the batch fails as a whole, leaving every row as it was.
   * The loop calls it; tests and operator tooling may too.
   */
  async publishOnce(): Promise<PublishedBatch> {
    const started = performance.now();
    const { db } = this.#options;
    let isolated = false;
    let result: BatchResult;
    try {
      result = await withKernelTx(db, (tx) => this.#fanOut(tx, false));
    } catch (error) {
      if (!(error instanceof FanoutAborted)) throw error;
      // Redo the batch with a savepoint per row, so only the failing rows are held back. The fast
      // path uses none: hundreds of subtransactions per batch would slow every snapshot.
      isolated = true;
      result = await withKernelTx(db, (tx) => this.#fanOut(tx, true));
    }
    this.#heartbeat = performance.now();
    const batch: PublishedBatch = {
      ...result,
      isolated,
      durationMs: Math.round(this.#heartbeat - started),
    };
    if (batch.selected > 0) this.#hook(() => this.#options.hooks?.onBatch?.(batch));
    return batch;
  }

  async #stop(): Promise<void> {
    if (this.#state === 'idle') {
      this.#state = 'stopped';
      return;
    }
    this.#state = 'stopping';
    clearInterval(this.#poll);
    clearTimeout(this.#reconnect);
    // An attempt in flight sees the state and closes what it opened.
    await this.#connecting;
    const session = this.#session;
    this.#session = undefined;
    await session?.close();
    await this.#draining;
    this.#state = 'stopped';
  }

  #wake(): void {
    if (this.#state !== 'running') return;
    if (this.#draining !== undefined) {
      this.#again = true;
      return;
    }
    if (performance.now() < this.#pausedUntil) return;
    this.#draining = this.#drain().finally(() => {
      this.#draining = undefined;
    });
  }

  /** Publishes until a batch comes back short with no wake-up meanwhile; never rejects. */
  async #drain(): Promise<void> {
    do {
      this.#again = false;
      try {
        const batch = await this.publishOnce();
        // A full batch: more rows are probably due.
        if (batch.selected >= this.#batchSize) this.#again = true;
      } catch (error) {
        this.#pausedUntil = performance.now() + this.#errorRetryMs;
        const { code, invariant } = mapPgError(error);
        this.#hook(() =>
          this.#options.hooks?.onBatchFailed?.({
            errorName: errorName(error),
            code,
            ...(invariant === undefined ? {} : { invariant }),
          }),
        );
        return;
      }
    } while (this.#again && this.#state === 'running');
  }

  async #fanOut(tx: Tx, isolate: boolean): Promise<BatchResult> {
    const { rows } = await txClient(tx).query<PendingRow>(SELECT_DUE, [this.#batchSize]);
    if (rows.length === 0) return { selected: 0, published: [], failures: [] };
    // Only a batch with rows is traced: an idle poll leaves no span. The delivery jobs it schedules
    // carry this span's traceparent (S02 design §8.3).
    return inSpan(
      'pos.outbox.publish',
      { root: true, attributes: { 'pos.batch_size': rows.length } },
      async (span) => {
        const result = await this.#fanOutRows(tx, rows, isolate);
        if (result.failures.length > 0) span.fail('FANOUT_FAILED');
        return result;
      },
    );
  }

  async #fanOutRows(tx: Tx, rows: readonly PendingRow[], isolate: boolean): Promise<BatchResult> {
    const client = txClient(tx);
    const published: PublishedEvent[] = [];
    const failures: FanoutFailure[] = [];
    for (const row of rows) {
      const subscriptions = this.#options.subscriptions.matching(row.event_type);
      const failed = await this.#addJobs(tx, row, subscriptions, isolate);
      if (failed === undefined) {
        published.push({
          eventId: row.id,
          eventType: row.event_type,
          tenantId: row.tenant_id,
          jobs: subscriptions.length,
          lagMs: Math.max(0, Math.round(row.age_ms)),
        });
      } else {
        failures.push(await this.#failed(tx, row, subscriptions, failed.error));
      }
    }
    if (published.length > 0) {
      await client.query(MARK_PUBLISHED, [published.map((event) => event.eventId)]);
      await this.#resolveReplayed(tx, rows, published);
    }
    return { selected: rows.length, published, failures };
  }

  /**
   * A published row that had failed before may be a replayed fan-out: its item is resolved, with a
   * `SYSTEM` audit row `kernel.dlq.resolved` for its tenant (S02 design §5.10).
   */
  async #resolveReplayed(
    tx: Tx,
    rows: readonly PendingRow[],
    published: readonly PublishedEvent[],
  ): Promise<void> {
    const done = new Set(published.map((event) => event.eventId));
    const failedBefore = rows.filter((row) => row.last_error_code !== null && done.has(row.id));
    if (failedBefore.length === 0) return;
    const { audit, deadLetters } = this.#options;
    const resolved = await deadLetters.resolvePublished(
      tx,
      failedBefore.map((row) => row.id),
      `job:${PUBLISHER_JOB_KEY}`,
    );
    for (const item of resolved) {
      if (item.tenantId === null) continue;
      await audit.appendSystem(tx, {
        tenantId: item.tenantId,
        action: 'kernel.dlq.resolved',
        jobKey: PUBLISHER_JOB_KEY,
        correlationId: item.correlationId,
        causationId: item.dlqId,
        aggregate: { type: DEAD_LETTER_ITEM_AGGREGATE, id: item.dlqId, revision: item.revision },
        before: { state: 'REPLAYING', revision: item.revision - 1 },
        after: { state: 'RESOLVED', revision: item.revision },
        dataOrigin: item.dataOrigin,
      });
    }
  }

  /**
   * Adds one delivery job per subscription. Resolves with the error that stopped it; without
   * isolation a failed statement throws {@link FanoutAborted} instead.
   */
  async #addJobs(
    tx: Tx,
    row: PendingRow,
    subscriptions: readonly Subscription[],
    isolate: boolean,
  ): Promise<{ readonly error: unknown } | undefined> {
    // E-09: a row nobody subscribes to is published without jobs.
    if (subscriptions.length === 0) return undefined;
    const { scheduler } = this.#options;
    const event = { eventId: row.id, tenantId: row.tenant_id, partitionKey: row.partition_key };
    let jobs: PreparedJob[];
    try {
      jobs = subscriptions.map((subscription) =>
        scheduler.prepare(deliveryJob(subscription, event)),
      );
    } catch (error) {
      return { error };
    }
    // The delivery continues the producing request: same correlation, caused by the event.
    const origin: JobOrigin = { correlationId: row.correlation_id, causationId: row.id };
    const schedule = async () => {
      for (const job of jobs) await scheduler.schedule(tx, job, origin);
    };
    if (!isolate) {
      try {
        await schedule();
      } catch (error) {
        throw new FanoutAborted(error);
      }
      return undefined;
    }
    try {
      await inSavepoint(tx, 'pos_fanout', schedule);
      return undefined;
    } catch (error) {
      return { error };
    }
  }

  /** Records a failed fan-out on its row: a retry after backoff, or a dead letter at the last. */
  async #failed(
    tx: Tx,
    row: PendingRow,
    subscriptions: readonly Subscription[],
    error: unknown,
  ): Promise<FanoutFailure> {
    const mapped = mapPgError(error);
    const attempts = Math.min(row.attempts + 1, MAX_FANOUT_ATTEMPTS);
    const failure = {
      eventId: row.id,
      eventType: row.event_type,
      tenantId: row.tenant_id,
      correlationId: row.correlation_id,
      attempts,
      errorCode: mapped.code,
      ...(mapped.invariant === undefined ? {} : { invariant: mapped.invariant }),
    };
    let handoffErrorCode: ErrorCode | undefined;
    if (attempts >= MAX_FANOUT_ATTEMPTS) {
      handoffErrorCode = await this.#deadLetter(tx, row, subscriptions, error, mapped);
      if (handoffErrorCode === undefined) return { ...failure, outcome: 'DEAD_LETTERED' };
    }
    const retryInMs = retryDelayMs(attempts, FANOUT_BACKOFF, this.#options.random);
    await txClient(tx).query(SCHEDULE_RETRY, [row.id, attempts, retryInMs, mapped.code]);
    return handoffErrorCode === undefined
      ? { ...failure, outcome: 'RETRY_SCHEDULED', retryDelayMs: retryInMs }
      : { ...failure, outcome: 'DEAD_LETTER_FAILED', handoffErrorCode, retryDelayMs: retryInMs };
  }

  /**
   * Marks the row `DEAD_LETTERED`, hands it to the sink and appends a `SYSTEM` audit row for its
   * tenant, under one savepoint. Resolves with the hand-off's error code when that failed.
   */
  async #deadLetter(
    tx: Tx,
    row: PendingRow,
    subscriptions: readonly Subscription[],
    error: unknown,
    mapped: PgErrorMapping,
  ): Promise<ErrorCode | undefined> {
    const { audit, clock, deadLetters } = this.#options;
    const permanent = mapped.invariant !== undefined || !ERROR_CATALOG[mapped.code].retryable;
    const item: OutboxDeadLetterItem = {
      sourceKind: 'OUTBOX_FANOUT',
      tenantId: row.tenant_id,
      outboxEventId: row.id,
      eventType: row.event_type,
      schemaVersion: Number(row.schema_version),
      consumerKeys: subscriptions.map((subscription) => subscription.consumerKey),
      attempts: MAX_FANOUT_ATTEMPTS,
      lastFailedAt: clock.now(),
      lastErrorCode: mapped.code,
      lastErrorClass: permanent ? 'PERMANENT' : 'TRANSIENT',
      errorFingerprint: errorFingerprint(error, mapped.code),
      correlationId: row.correlation_id,
      dataOrigin: row.data_origin,
    };
    try {
      await inSavepoint(tx, 'pos_dead_letter', async () => {
        await txClient(tx).query(MARK_DEAD_LETTERED, [row.id, MAX_FANOUT_ATTEMPTS, mapped.code]);
        const record = await deadLetters.deadLetterEvent(tx, item);
        await audit.appendSystem(tx, {
          tenantId: row.tenant_id,
          action: record.reopened ? 'kernel.dlq.replayFailed' : 'kernel.outbox.deadLettered',
          result: 'ERROR',
          errorCode: mapped.code,
          jobKey: PUBLISHER_JOB_KEY,
          correlationId: row.correlation_id,
          causationId: row.id,
          aggregate: {
            type: row.aggregate_type,
            id: row.aggregate_id,
            revision: Number(row.aggregate_revision),
          },
          refs: { subjects: [{ type: DEAD_LETTER_ITEM_AGGREGATE, id: record.dlqId }] },
          dataOrigin: row.data_origin,
          occurredAt: item.lastFailedAt,
        });
      });
      return undefined;
    } catch (handoff) {
      return mapPgError(handoff).code;
    }
  }

  async #connect(): Promise<void> {
    let session: NotificationListener;
    try {
      session = await this.#options.db.listen('kernel', [OUTBOX_CHANNEL], {
        onNotification: () => {
          this.#wake();
        },
        onLost: (error) => {
          this.#lost(error);
        },
      });
    } catch (error) {
      if (this.#state !== 'running') return;
      this.#listenFailures += 1;
      const retryInMs = this.#listenDelay(this.#listenFailures);
      this.#emit({
        type: 'connect_failed',
        attempt: this.#listenFailures,
        retryInMs,
        errorName: errorName(error),
      });
      this.#listenIn(retryInMs);
      return;
    }
    if (this.#state !== 'running') {
      await session.close();
      return;
    }
    this.#session = session;
    this.#listenFailures = 0;
    this.#emit({ type: 'listening', reconnected: this.#listenedBefore });
    this.#listenedBefore = true;
    // Notifications sent while no session listened are gone; publish what they announced.
    this.#wake();
  }

  #lost(error: Error): void {
    this.#session = undefined;
    if (this.#state !== 'running') return;
    this.#emit({ type: 'lost', errorName: error.name });
    this.#listenIn(this.#listenDelay(1));
  }

  #listenIn(ms: number): void {
    this.#reconnect = setTimeout(() => {
      this.#connecting = this.#connect();
    }, ms);
    this.#reconnect.unref();
  }

  #listenDelay(attempt: number): number {
    const delay = this.#options.listenRetryDelayMs;
    return delay === undefined ? listenRetryDelayMs(attempt, this.#options.random) : delay(attempt);
  }

  #emit(event: PublisherListenerEvent): void {
    this.#hook(() => this.#options.hooks?.onListener?.(event));
  }

  /** Telemetry must never fail publication. */
  #hook(fn: () => void): void {
    try {
      fn();
    } catch {
      // Ignored: hooks only observe.
    }
  }
}

/** Runs `fn` under a savepoint: a failure undoes only its work and keeps the transaction usable. */
async function inSavepoint(tx: Tx, name: string, fn: () => Promise<void>): Promise<void> {
  const client = txClient(tx);
  await client.query(`SAVEPOINT ${name}`);
  try {
    await fn();
  } catch (error) {
    await client.query(`ROLLBACK TO SAVEPOINT ${name}`);
    await client.query(`RELEASE SAVEPOINT ${name}`);
    throw error;
  }
  await client.query(`RELEASE SAVEPOINT ${name}`);
}

function errorName(error: unknown): string {
  return error instanceof Error ? error.name : typeof error;
}
