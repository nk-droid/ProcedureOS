import type {
  AggregateLock,
  Clock,
  CorrelationId,
  DataOrigin,
  Instant,
  IntegrationJobStatus,
  PrefixedId,
  TenantId,
  Tx,
} from '@procedureos/contracts';
import { KernelError, KernelInvariantError, TenantRepository, moduleDb } from '@procedureos/kernel';
import type { Selectable } from 'kysely';
import type { IntegrationJobsTable, IntegrationTables, JobPrincipalMode } from './schema.js';
import {
  bigintNumber,
  compact,
  instant,
  invalidStored,
  jsonObject,
  jsonText,
  nullableInstant,
  nullableJsonObject,
  nullableJsonText,
  nullablePrefixed,
  optionalDate,
  prefixed,
} from './stored.js';
import type { JsonObject } from './stored.js';

/** How long a claimed job stays `DISPATCHED` before the reconcile sweep treats it as lost. */
export const DISPATCH_LEASE_MS = 2 * 60_000;

/** Statuses a dispatcher may claim (S15 design §6.2). */
const CLAIMABLE: readonly IntegrationJobStatus[] = ['INTENT_RECORDED', 'FAILED_RETRYABLE'];

type JobRow = Selectable<IntegrationJobsTable>;

const COLUMNS = [
  'id',
  'connection_id',
  'adapter_key',
  'adapter_version',
  'operation',
  'idempotency_key',
  'request_hash',
  'intent',
  'status',
  'principal_mode',
  'on_behalf_of',
  'authorizing_command_id',
  'origin_module',
  'origin_aggregate_type',
  'origin_aggregate_id',
  'origin_revision',
  'decision_ref',
  'attempt_count',
  'max_attempts',
  'next_attempt_at',
  'dispatch_lease_until',
  'last_attempt_at',
  'last_error_code',
  'last_error_detail',
  'reconcile_attempts',
  'next_reconcile_at',
  'external_operation_id',
  'receipt',
  'dead_letter_item_id',
  'correlation_id',
  'causation_id',
  'data_origin',
  'namespace',
  'created_at',
  'updated_at',
  'revision',
] as const satisfies readonly (keyof JobRow)[];

/** The runtime decision that authorized the effect (SRS §11.1.1). */
export type DecisionRef = {
  readonly decisionId: string;
  readonly decisionRevision: number;
  readonly obligationRevision: number;
  readonly obligationKey?: string;
};

export type IntegrationJob = {
  readonly id: PrefixedId<'ijb'>;
  readonly tenantId: TenantId;
  readonly connectionId: PrefixedId<'ixn'>;
  readonly adapterKey: string;
  readonly adapterVersion: string;
  readonly operation: string;
  readonly idempotencyKey: string;
  readonly requestHash: string;
  readonly intent: JsonObject;
  readonly status: IntegrationJobStatus;
  readonly principalMode: JobPrincipalMode;
  readonly onBehalfOf: string | null;
  readonly authorizingCommandId: string | null;
  readonly originModule: string;
  readonly originAggregateType: string;
  readonly originAggregateId: string;
  readonly originRevision: number | null;
  readonly decisionRef: DecisionRef | null;
  readonly attemptCount: number;
  readonly maxAttempts: number;
  readonly nextAttemptAt: Instant | null;
  readonly dispatchLeaseUntil: Instant | null;
  readonly lastAttemptAt: Instant | null;
  readonly lastErrorCode: string | null;
  readonly lastErrorDetail: JsonObject | null;
  readonly reconcileAttempts: number;
  readonly nextReconcileAt: Instant | null;
  readonly externalOperationId: string | null;
  readonly receipt: JsonObject | null;
  readonly deadLetterItemId: PrefixedId<'dlq'> | null;
  readonly correlationId: CorrelationId;
  readonly causationId: string | null;
  readonly dataOrigin: DataOrigin;
  readonly namespace: string | null;
  readonly createdAt: Instant;
  readonly updatedAt: Instant;
  readonly revision: number;
};

/** A business intent to record before any external call (S15 design §6.1, S15-DR-052). */
export type NewIntegrationJob = {
  readonly id: PrefixedId<'ijb'>;
  readonly connectionId: PrefixedId<'ixn'>;
  readonly adapterKey: string;
  readonly adapterVersion: string;
  readonly operation: string;
  readonly idempotencyKey: string;
  readonly requestHash: string;
  readonly intent: JsonObject;
  readonly principalMode: JobPrincipalMode;
  readonly onBehalfOf?: string | null;
  readonly authorizingCommandId?: string | null;
  readonly originModule: string;
  readonly originAggregateType: string;
  readonly originAggregateId: string;
  readonly originRevision?: number | null;
  readonly decisionRef?: DecisionRef | null;
  readonly maxAttempts?: number;
  /** Default: due now. */
  readonly nextAttemptAt?: Instant;
  readonly correlationId: CorrelationId;
  readonly causationId?: string | null;
  readonly dataOrigin?: DataOrigin;
  readonly namespace?: string | null;
};

/** The dispatch, receipt and reconcile columns a transition may change. */
export type IntegrationJobPatch = {
  readonly status?: IntegrationJobStatus;
  readonly attemptCount?: number;
  readonly maxAttempts?: number;
  readonly nextAttemptAt?: Instant | null;
  readonly dispatchLeaseUntil?: Instant | null;
  readonly lastAttemptAt?: Instant | null;
  readonly lastErrorCode?: string | null;
  readonly lastErrorDetail?: JsonObject | null;
  readonly reconcileAttempts?: number;
  readonly nextReconcileAt?: Instant | null;
  readonly externalOperationId?: string | null;
  readonly receipt?: JsonObject | null;
  readonly deadLetterItemId?: PrefixedId<'dlq'> | null;
};

export type RecordedIntent = {
  readonly job: IntegrationJob;
  /** True when the intent was already recorded with the same request hash. */
  readonly replayed: boolean;
};

const db = (tx: Tx) => moduleDb<IntegrationTables>(tx);

function decisionRefOf(value: unknown): DecisionRef | null {
  const stored = nullableJsonObject(value, 'decision ref');
  if (stored === null) return null;
  const { decisionId, decisionRevision, obligationRevision, obligationKey } = stored;
  if (
    typeof decisionId !== 'string' ||
    typeof decisionRevision !== 'number' ||
    typeof obligationRevision !== 'number'
  ) {
    return invalidStored('decision ref', value);
  }
  if (obligationKey === undefined) return { decisionId, decisionRevision, obligationRevision };
  if (typeof obligationKey !== 'string') return invalidStored('decision ref', value);
  return { decisionId, decisionRevision, obligationRevision, obligationKey };
}

function decisionRefText(ref: DecisionRef | null | undefined): string | null | undefined {
  if (ref === undefined || ref === null) return ref;
  return jsonText({
    decisionId: ref.decisionId,
    decisionRevision: ref.decisionRevision,
    obligationRevision: ref.obligationRevision,
    ...(ref.obligationKey === undefined ? {} : { obligationKey: ref.obligationKey }),
  });
}

function toJob(row: JobRow): IntegrationJob {
  return {
    id: prefixed('ijb', row.id),
    tenantId: prefixed('tnt', row.tenant_id),
    connectionId: prefixed('ixn', row.connection_id),
    adapterKey: row.adapter_key,
    adapterVersion: row.adapter_version,
    operation: row.operation,
    idempotencyKey: row.idempotency_key,
    requestHash: row.request_hash,
    intent: jsonObject(row.intent, 'job intent'),
    status: row.status,
    principalMode: row.principal_mode,
    onBehalfOf: row.on_behalf_of,
    authorizingCommandId: row.authorizing_command_id,
    originModule: row.origin_module,
    originAggregateType: row.origin_aggregate_type,
    originAggregateId: row.origin_aggregate_id,
    originRevision: row.origin_revision === null ? null : bigintNumber(row.origin_revision),
    decisionRef: decisionRefOf(row.decision_ref),
    attemptCount: row.attempt_count,
    maxAttempts: row.max_attempts,
    nextAttemptAt: nullableInstant(row.next_attempt_at),
    dispatchLeaseUntil: nullableInstant(row.dispatch_lease_until),
    lastAttemptAt: nullableInstant(row.last_attempt_at),
    lastErrorCode: row.last_error_code,
    lastErrorDetail: nullableJsonObject(row.last_error_detail, 'job error detail'),
    reconcileAttempts: row.reconcile_attempts,
    nextReconcileAt: nullableInstant(row.next_reconcile_at),
    externalOperationId: row.external_operation_id,
    receipt: nullableJsonObject(row.receipt, 'job receipt'),
    deadLetterItemId: nullablePrefixed('dlq', row.dead_letter_item_id),
    correlationId: prefixed('cor', row.correlation_id),
    causationId: row.causation_id,
    dataOrigin: row.data_origin,
    namespace: row.namespace,
    createdAt: instant(row.created_at),
    updatedAt: instant(row.updated_at),
    revision: bigintNumber(row.revision),
  };
}

/**
 * `integration_jobs` (migration 0010, S15 design §3.2, §6). Reads and OCC transitions go through
 * the kernel's {@link TenantRepository}; `tenantId` arguments must be the transaction's tenant, and
 * RLS hides or refuses anything else.
 */
export class IntegrationJobRepository {
  readonly #base: TenantRepository<JobRow>;
  readonly #clock: Clock;

  constructor(clock: Clock) {
    this.#clock = clock;
    this.#base = new TenantRepository<JobRow>(
      { aggregate: 'integration_job', table: 'public.integration_jobs', columns: COLUMNS },
      clock,
    );
  }

  get aggregateLock(): AggregateLock {
    return this.#base.aggregateLock;
  }

  async findById(tx: Tx, id: string): Promise<IntegrationJob | null> {
    const row = await this.#base.findById(tx, id);
    return row === null ? null : toJob(row);
  }

  /** `SELECT … FOR UPDATE`; required before {@link update}. */
  async lock(tx: Tx, id: string): Promise<IntegrationJob | null> {
    const row = await this.#base.lockById(tx, id);
    return row === null ? null : toJob(row);
  }

  async findByIdempotencyKey(
    tx: Tx,
    tenantId: TenantId,
    key: {
      readonly connectionId: string;
      readonly operation: string;
      readonly idempotencyKey: string;
    },
  ): Promise<IntegrationJob | null> {
    const row = await db(tx)
      .selectFrom('integration_jobs')
      .selectAll()
      .where('tenant_id', '=', tenantId)
      .where('connection_id', '=', key.connectionId)
      .where('operation', '=', key.operation)
      .where('idempotency_key', '=', key.idempotencyKey)
      .executeTakeFirst();
    return row === undefined ? null : toJob(row);
  }

  /**
   * Records the intent once per (connection, operation, idempotency key) (S15-DR-052). Recording
   * it again, including from a concurrent transaction, returns the existing job when the request
   * hash matches and fails with `IDEMPOTENCY_KEY_REUSED` when it does not.
   */
  async recordIntent(
    tx: Tx,
    tenantId: TenantId,
    input: NewIntegrationJob,
  ): Promise<RecordedIntent> {
    const now = this.#clock.now();
    const inserted = await db(tx)
      .insertInto('integration_jobs')
      .values({
        id: input.id,
        tenant_id: tenantId,
        connection_id: input.connectionId,
        adapter_key: input.adapterKey,
        adapter_version: input.adapterVersion,
        operation: input.operation,
        idempotency_key: input.idempotencyKey,
        request_hash: input.requestHash,
        intent: jsonText(input.intent),
        principal_mode: input.principalMode,
        on_behalf_of: input.onBehalfOf,
        authorizing_command_id: input.authorizingCommandId,
        origin_module: input.originModule,
        origin_aggregate_type: input.originAggregateType,
        origin_aggregate_id: input.originAggregateId,
        origin_revision: input.originRevision,
        decision_ref: decisionRefText(input.decisionRef),
        max_attempts: input.maxAttempts,
        next_attempt_at: input.nextAttemptAt ?? now,
        correlation_id: input.correlationId,
        causation_id: input.causationId,
        data_origin: input.dataOrigin,
        namespace: input.namespace,
        created_at: now,
        updated_at: now,
      })
      .onConflict((oc) => oc.constraint('integration_jobs_idempotency_key').doNothing())
      .returningAll()
      .executeTakeFirst();
    if (inserted !== undefined) return { job: toJob(inserted), replayed: false };

    const existing = await this.findByIdempotencyKey(tx, tenantId, input);
    if (existing === null) {
      throw new KernelInvariantError(
        'integration.intent_conflict_unresolved',
        `intent ${input.operation} conflicted but no job was found`,
      );
    }
    if (existing.requestHash !== input.requestHash) {
      throw new KernelError(
        'IDEMPOTENCY_KEY_REUSED',
        `idempotency key of job ${existing.id} was reused with a different request`,
      );
    }
    return { job: existing, replayed: true };
  }

  /**
   * Claims the tenant's next due job for dispatch (S15 design §6.3): `FOR UPDATE SKIP LOCKED`, so
   * concurrent dispatchers never wait on or take the same job. The claim moves it to `DISPATCHED`
   * with a {@link DISPATCH_LEASE_MS} lease and counts the attempt; `null` when nothing is due.
   */
  async claimNextDue(tx: Tx, tenantId: TenantId): Promise<IntegrationJob | null> {
    const now = new Date(this.#clock.now());
    const leaseUntil = new Date(now.getTime() + DISPATCH_LEASE_MS);
    const row = await db(tx)
      .updateTable('integration_jobs')
      .set((eb) => ({
        status: 'DISPATCHED',
        attempt_count: eb('attempt_count', '+', 1),
        dispatch_lease_until: leaseUntil,
        last_attempt_at: now,
        updated_at: now,
        revision: eb('revision', '+', eb.lit(1).$castTo<string>()),
      }))
      .where('tenant_id', '=', tenantId)
      .where('id', '=', (eb) =>
        eb
          .selectFrom('integration_jobs')
          .select('id')
          .where('tenant_id', '=', tenantId)
          .where('status', 'in', CLAIMABLE)
          .where('next_attempt_at', '<=', now)
          .whereRef('attempt_count', '<', 'max_attempts')
          .orderBy('next_attempt_at')
          .orderBy('id')
          .limit(1)
          .forUpdate()
          .skipLocked(),
      )
      .returningAll()
      .executeTakeFirst();
    return row === undefined ? null : toJob(row);
  }

  /** Jobs recorded for one origin aggregate, oldest first (e.g. to cancel a run's intents). */
  async listByOrigin(
    tx: Tx,
    tenantId: TenantId,
    originAggregateType: string,
    originAggregateId: string,
  ): Promise<IntegrationJob[]> {
    const rows = await db(tx)
      .selectFrom('integration_jobs')
      .selectAll()
      .where('tenant_id', '=', tenantId)
      .where('origin_aggregate_type', '=', originAggregateType)
      .where('origin_aggregate_id', '=', originAggregateId)
      .orderBy('created_at')
      .orderBy('id')
      .execute();
    return rows.map(toJob);
  }

  /** OCC transition of a row locked by {@link lock} in this transaction. */
  async update(
    tx: Tx,
    id: string,
    expectedRevision: number,
    patch: IntegrationJobPatch,
  ): Promise<IntegrationJob> {
    const row = await this.#base.updateWithRevision(
      tx,
      id,
      expectedRevision,
      compact<JobRow>({
        status: patch.status,
        attempt_count: patch.attemptCount,
        max_attempts: patch.maxAttempts,
        next_attempt_at: optionalDate(patch.nextAttemptAt),
        dispatch_lease_until: optionalDate(patch.dispatchLeaseUntil),
        last_attempt_at: optionalDate(patch.lastAttemptAt),
        last_error_code: patch.lastErrorCode,
        last_error_detail:
          patch.lastErrorDetail === undefined ? undefined : nullableJsonText(patch.lastErrorDetail),
        reconcile_attempts: patch.reconcileAttempts,
        next_reconcile_at: optionalDate(patch.nextReconcileAt),
        external_operation_id: patch.externalOperationId,
        receipt: patch.receipt === undefined ? undefined : nullableJsonText(patch.receipt),
        dead_letter_item_id: patch.deadLetterItemId,
      }),
    );
    return toJob(row);
  }
}
