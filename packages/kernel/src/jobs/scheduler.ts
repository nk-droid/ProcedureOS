import { Buffer } from 'node:buffer';
import {
  CORRELATION_ID_PATTERN,
  OPERATION_NAME_PATTERN,
  ULID_PATTERN,
  parseId,
  parseInstant,
} from '@procedureos/contracts';
import type {
  ContinuationRef,
  CorrelationId,
  IdGenerator,
  Instant,
  JobBackoff,
  JobKeyMode,
  JobScheduler,
  JobSpec,
  PrefixedId,
  Principal,
  TenantId,
  Tx,
} from '@procedureos/contracts';
import { z } from 'zod';
import { txBoundTenant, txClient, txContext, txPool } from '../db/tx.js';
import { KernelInvariantError } from '../errors/invariant.js';
import { TRACEPARENT_PATTERN, currentTraceparent } from '../telemetry/tracing.js';
import { backoffProblem } from './backoff.js';
import {
  JOB_KEY_PATTERN,
  JOB_PAYLOAD_MAX_BYTES,
  MAX_JOB_ATTEMPTS,
  MAX_JOB_PRIORITY,
  MIN_JOB_PRIORITY,
  QUEUE_NAME_PATTERN,
  maxAttemptsProblem,
  timeoutProblem,
} from './define-task.js';
import type { AnyTaskDefinition, TaskRegistry } from './define-task.js';

/**
 * `JobScheduler` over Graphile Worker (S02-DR-085, S02-DR-086, PRG-DEC-01). Jobs are added through
 * `kernel.enqueue_job` in the caller's transaction, so a job exists exactly when the state change
 * that scheduled it commits. The stored payload is the envelope `{ data, __pos }` (S02 design §5.9):
 * `__pos` carries the tenant, correlation and causation into the job's context, and the logical
 * attempt accounting of the task wrapper.
 */

export const JOB_KEY_MODES: readonly JobKeyMode[] = ['replace', 'preserve_run_at', 'unsafe_dedupe'];

/** Graphile's own attempts per physical job: crashes and failed hand-offs only (S02-DR-087). */
export const PHYSICAL_MAX_ATTEMPTS = 3;

const TENANT_ID = /^tnt_[0-7][0-9A-HJKMNP-TV-Z]{25}$/;
const AUDIT_EVENT_ID = /^aud_[0-7][0-9A-HJKMNP-TV-Z]{25}$/;
const DLQ_ID = /^dlq_[0-7][0-9A-HJKMNP-TV-Z]{25}$/;

/** The user decision a job continues (S03-DR-044), as stored in `__pos`. */
const ContinuationSchema = z.strictObject({
  command: z.string().max(64).regex(OPERATION_NAME_PATTERN),
  auditEventId: z.string().regex(AUDIT_EVENT_ID),
  correlationId: z.string().regex(CORRELATION_ID_PATTERN),
});

/**
 * Job metadata in the stored payload (`__pos`). Unknown fields from a newer kernel are kept, so a
 * retry scheduled by an older worker does not drop them.
 */
const JobMetaSchema = z.looseObject({
  v: z.literal(1),
  tenantId: z.string().regex(TENANT_ID).nullable(),
  correlationId: z.string().regex(CORRELATION_ID_PATTERN),
  causationId: z.string().max(64).nullable(),
  /** The logical job: one chain of physical attempts. */
  chainId: z.string().regex(ULID_PATTERN),
  baseKey: z.string().min(1).max(220),
  attempt: z.number().int().min(1).max(MAX_JOB_ATTEMPTS),
  maxAttempts: z.number().int().min(1).max(MAX_JOB_ATTEMPTS),
  timeoutMs: z.number().int().positive(),
  backoff: z.strictObject({ baseMs: z.number().int(), capMs: z.number().int() }),
  queue: z.string().regex(QUEUE_NAME_PATTERN).nullable(),
  priority: z.number().int().nullable(),
  installationId: z.string().max(256).optional(),
  cloudId: z.string().max(256).optional(),
  /** The accountId the job acts for: the user whose request scheduled it. */
  onBehalfOf: z.string().min(1).max(128).optional(),
  /** Set only for jobs a `SAMPLE` request scheduled: the job runs in that workspace too. */
  workspace: z.literal('SAMPLE').optional(),
  /** The real account operating the sample persona that scheduled the job. */
  operatorAccountId: z.string().min(1).max(128).optional(),
  continuationOf: ContinuationSchema.optional(),
  firstFailedAt: z.string().max(40).optional(),
  /** A replay of this dead-letter item: its outcome resolves or reopens the item (§5.10). */
  dlqId: z.string().regex(DLQ_ID).optional(),
  /**
   * The W3C `traceparent` of the sampled span that scheduled the job (S02 design §8.3): every
   * attempt's `pos.job` span links to it. Absent when tracing is off or the span was not sampled;
   * a malformed value is dropped rather than failing the job.
   */
  traceparent: z.string().regex(TRACEPARENT_PATTERN).optional().catch(undefined),
});

export type JobMeta = z.output<typeof JobMetaSchema>;

/** A job payload as stored. */
export type JobEnvelope = { readonly data: unknown; readonly __pos: JobMeta };

/** The envelope of a stored job, or `null` when the payload is not one. */
export function parseJobEnvelope(payload: unknown): JobEnvelope | null {
  if (typeof payload !== 'object' || payload === null || !('data' in payload)) return null;
  const meta = JobMetaSchema.safeParse((payload as { __pos?: unknown }).__pos);
  return meta.success ? { data: payload.data, __pos: meta.data } : null;
}

/** Where a job scheduled outside a request (a kernel transaction) comes from. */
export type JobOrigin = {
  readonly correlationId: CorrelationId;
  readonly causationId?: string | null;
};

/** A validated {@link JobSpec} with the task's defaults applied. */
export type PreparedJob = {
  readonly definition: AnyTaskDefinition;
  /** The task payload as the schema parsed it. */
  readonly data: unknown;
  readonly tenantId: TenantId | null;
  readonly runAt: Instant | null;
  readonly jobKey: string | null;
  readonly jobKeyMode: JobKeyMode;
  readonly maxAttempts: number;
  readonly priority: number | null;
  readonly queue: string | null;
  readonly backoff: JobBackoff;
  readonly timeoutMs: number;
  /**
   * The accountId the job acts for; by default the user of the scheduling request, or the user a
   * scheduling job acts for.
   */
  readonly onBehalfOf?: string;
  /**
   * The controlled user decision the job carries out (S03-DR-044); the command pipeline sets it
   * once that decision's `COMMAND` audit event exists.
   */
  readonly continuationOf?: ContinuationRef;
  /**
   * The dead-letter item this job replays (S02 design §5.10), carried as `__pos.dlqId` by the job
   * and its retries; set by the replay of an item only.
   */
  readonly replayOf?: PrefixedId<'dlq'>;
};

/** The next logical attempt of a failed job (task wrapper). */
export type JobRetry = {
  readonly task: string;
  readonly data: unknown;
  /** Metadata of the next attempt: `attempt` already incremented. */
  readonly meta: JobMeta;
  readonly runAt: Instant;
};

export type JobSchedulerOptions = {
  readonly tasks: TaskRegistry;
  readonly ids: IdGenerator;
};

type Insert = {
  readonly task: string;
  readonly envelope: JobEnvelope;
  readonly runAt: Instant | null;
  readonly jobKey: string | null;
  readonly jobKeyMode: JobKeyMode;
  readonly queue: string | null;
  readonly priority: number | null;
};

const invalid = (invariant: string, message: string) =>
  new KernelInvariantError(`jobs.${invariant}`, message);

/** The user a request's principal acts for, if any. */
function actingFor(principal: Principal | undefined): string | undefined {
  switch (principal?.type) {
    case 'USER':
      return principal.accountId;
    case 'SYSTEM_JOB':
      return principal.onBehalfOf;
    case 'AGENT_ON_BEHALF_OF_USER':
    case 'APP':
    case undefined:
      return undefined;
  }
}

export class KernelJobScheduler implements JobScheduler {
  readonly #tasks: TaskRegistry;
  readonly #ids: IdGenerator;

  constructor(options: JobSchedulerOptions) {
    this.#tasks = options.tasks;
    this.#ids = options.ids;
  }

  /** The tasks this scheduler accepts jobs for. */
  get tasks(): TaskRegistry {
    return this.#tasks;
  }

  /**
   * Validates `spec` against its task without the database: a handler context calls it when the
   * handler schedules, so a bad spec fails the handler instead of the commit. Throws
   * {@link KernelInvariantError} (a code defect) for an unknown task, an invalid or oversize
   * payload (> 32 KiB of JSON), a missing or unexpected tenant, or an out-of-range option.
   */
  prepare(spec: JobSpec): PreparedJob {
    const definition = this.#tasks.get(spec.task);
    if (definition === undefined) {
      throw invalid('unknown_task', `${spec.task} is not a registered task`);
    }
    const key = definition.key;
    const parsed = definition.payload.safeParse(spec.payload);
    if (!parsed.success) {
      throw invalid('invalid_payload', `${key} payload does not match the task schema`);
    }
    const json = JSON.stringify(parsed.data) as string | undefined;
    if (json === undefined) throw invalid('invalid_payload', `${key} payload is not JSON`);
    const bytes = Buffer.byteLength(json, 'utf8');
    if (bytes > JOB_PAYLOAD_MAX_BYTES) {
      throw invalid(
        'payload_too_large',
        `${key} payload is ${String(bytes)} bytes; at most ${String(JOB_PAYLOAD_MAX_BYTES)}`,
      );
    }

    if (definition.scope === 'TENANT') {
      if (spec.tenantId === undefined) {
        throw invalid('tenant_required', `${key} is a TENANT task and needs tenantId`);
      }
      if (!parseId(spec.tenantId, 'tnt').ok) {
        throw invalid('invalid_tenant', `${key} tenantId is not a tenant ID`);
      }
    } else if (spec.tenantId !== undefined) {
      throw invalid('platform_tenant', `${key} is a PLATFORM task and takes no tenantId`);
    }

    if (spec.runAt !== undefined && !parseInstant(spec.runAt).ok) {
      throw invalid('invalid_run_at', `${key} runAt is not an instant`);
    }
    if (spec.jobKey !== undefined && !JOB_KEY_PATTERN.test(spec.jobKey)) {
      throw invalid('invalid_job_key', `${key} jobKey must be 1 to 200 printable characters, no #`);
    }
    const jobKeyMode = spec.jobKeyMode ?? 'replace';
    if (!JOB_KEY_MODES.includes(jobKeyMode)) {
      throw invalid('invalid_job_key_mode', `${key} jobKeyMode is unknown`);
    }
    const maxAttempts = spec.maxAttempts ?? definition.maxAttempts;
    const attemptsProblem = maxAttemptsProblem(maxAttempts);
    if (attemptsProblem !== null)
      throw invalid('invalid_max_attempts', `${key} ${attemptsProblem}`);
    const priority = spec.priority ?? null;
    if (
      priority !== null &&
      (!Number.isInteger(priority) || priority < MIN_JOB_PRIORITY || priority > MAX_JOB_PRIORITY)
    ) {
      throw invalid('invalid_priority', `${key} priority must be an integer from -1000 to 1000`);
    }
    const queue = spec.queue ?? definition.queueFor(parsed.data) ?? null;
    if (queue !== null && !QUEUE_NAME_PATTERN.test(queue)) {
      throw invalid('invalid_queue', `${key} queue is not a queue name`);
    }
    const backoff = spec.backoff ?? definition.backoff;
    const backoffIssue = backoffProblem(backoff);
    if (backoffIssue !== null) throw invalid('invalid_backoff', `${key} ${backoffIssue}`);
    const timeoutMs = spec.timeoutMs ?? definition.timeoutMs;
    const timeoutIssue = timeoutProblem(timeoutMs);
    if (timeoutIssue !== null) throw invalid('invalid_timeout', `${key} ${timeoutIssue}`);

    return {
      definition,
      data: parsed.data,
      tenantId: spec.tenantId ?? null,
      runAt: spec.runAt ?? null,
      jobKey: spec.jobKey ?? null,
      jobKeyMode,
      maxAttempts,
      priority,
      queue,
      backoff: { baseMs: backoff.baseMs, capMs: backoff.capMs },
      timeoutMs,
    };
  }

  /**
   * Enqueues `spec` in `tx` (see {@link KernelJobScheduler.prepare} for what throws). A `TENANT`
   * job needs a transaction bound to its tenant, or a kernel transaction; a `PLATFORM` job needs a
   * kernel transaction. Correlation and causation come from the transaction's request context;
   * `origin` supplies them for kernel transactions, which otherwise start a new correlation. The
   * job acts for the request's user (`onBehalfOf`) unless the prepared job names one.
   */
  async schedule(tx: Tx, spec: JobSpec | PreparedJob, origin?: JobOrigin): Promise<void> {
    const job = 'definition' in spec ? spec : this.prepare(spec);
    this.#checkTransaction(tx, job.definition, job.tenantId);
    const context = txContext(tx);
    if (
      job.continuationOf !== undefined &&
      !ContinuationSchema.safeParse(job.continuationOf).success
    ) {
      throw invalid('invalid_continuation', `${job.definition.key} continuation is malformed`);
    }
    if (job.replayOf !== undefined && !DLQ_ID.test(job.replayOf)) {
      throw invalid('invalid_replay', `${job.definition.key} replays no dead-letter item`);
    }
    const onBehalfOf = job.onBehalfOf ?? actingFor(context?.principal);
    const correlationId = origin?.correlationId ?? context?.correlationId ?? this.#ids.next('cor');
    const causationId =
      origin === undefined ? (context?.causationId ?? null) : (origin.causationId ?? null);
    // A bare ULID: no ID prefix is registered for job chains.
    const chainId = this.#ids.next('cor').slice('cor_'.length);
    const traceparent = currentTraceparent();
    const meta: JobMeta = {
      v: 1,
      tenantId: job.tenantId,
      correlationId,
      causationId,
      chainId,
      baseKey: job.jobKey ?? `chain:${chainId}`,
      attempt: 1,
      maxAttempts: job.maxAttempts,
      timeoutMs: job.timeoutMs,
      backoff: job.backoff,
      queue: job.queue,
      priority: job.priority,
      ...(context === undefined
        ? {}
        : { installationId: context.installationId, cloudId: context.cloudId }),
      ...(onBehalfOf === undefined ? {} : { onBehalfOf }),
      ...(context?.workspace === 'SAMPLE'
        ? {
            workspace: 'SAMPLE' as const,
            ...(context.operator === undefined
              ? {}
              : { operatorAccountId: context.operator.accountId }),
          }
        : {}),
      ...(job.continuationOf === undefined ? {} : { continuationOf: job.continuationOf }),
      ...(job.replayOf === undefined ? {} : { dlqId: job.replayOf }),
      ...(traceparent === undefined ? {} : { traceparent }),
    };
    await insert(tx, {
      task: job.definition.key,
      envelope: { data: job.data, __pos: meta },
      runAt: job.runAt,
      jobKey: job.jobKey,
      jobKeyMode: job.jobKeyMode,
      queue: job.queue,
      priority: job.priority,
    });
  }

  /**
   * Cancels the pending job `jobKey` of the transaction's tenant and its scheduled retries; `false`
   * when it is running or absent (S02-DR-086). On a kernel transaction `tenantId` names the tenant;
   * without it the key is a platform job's.
   */
  async cancel(tx: Tx, jobKey: string, tenantId?: TenantId): Promise<boolean> {
    if (!JOB_KEY_PATTERN.test(jobKey)) {
      throw invalid('invalid_job_key', 'jobKey must be 1 to 200 printable characters, no #');
    }
    if (tenantId !== undefined && !parseId(tenantId, 'tnt').ok) {
      throw invalid('invalid_tenant', 'tenantId is not a tenant ID');
    }
    const result = await txClient(tx).query<{ cancelled: boolean }>(
      'SELECT kernel.cancel_job($1, $2) AS cancelled',
      [jobKey, tenantId ?? null],
    );
    return result.rows[0]?.cancelled === true;
  }

  /**
   * Kernel-internal (task wrapper): schedules the next logical attempt as the physical job
   * `<baseKey>#a<n>` (S02-DR-087). `unsafe_dedupe` keeps a re-run of the failed attempt (after a
   * crash) from adding the same retry twice.
   */
  async reschedule(tx: Tx, retry: JobRetry): Promise<void> {
    const definition = this.#tasks.get(retry.task);
    if (definition === undefined) {
      throw invalid('unknown_task', `${retry.task} is not a registered task`);
    }
    this.#checkTransaction(tx, definition, retry.meta.tenantId as TenantId | null);
    await insert(tx, {
      task: definition.key,
      envelope: { data: retry.data, __pos: retry.meta },
      runAt: retry.runAt,
      jobKey: `${retry.meta.baseKey}#a${String(retry.meta.attempt)}`,
      jobKeyMode: 'unsafe_dedupe',
      queue: retry.meta.queue,
      priority: retry.meta.priority,
    });
  }

  #checkTransaction(tx: Tx, definition: AnyTaskDefinition, tenantId: TenantId | null): void {
    const pool = txPool(tx);
    const bound = txBoundTenant(tx);
    if (definition.scope === 'PLATFORM') {
      if (pool !== 'kernel') {
        throw invalid('platform_needs_kernel_tx', `${definition.key} needs a kernel transaction`);
      }
      return;
    }
    if (bound === undefined && pool !== 'kernel') {
      throw invalid('unbound_tx', `${definition.key} needs a transaction bound to its tenant`);
    }
    if (bound !== undefined && bound !== tenantId) {
      throw invalid(
        'tenant_mismatch',
        `${definition.key} names a tenant other than the transaction's`,
      );
    }
  }
}

async function insert(tx: Tx, job: Insert): Promise<void> {
  await txClient(tx).query(
    'SELECT kernel.enqueue_job($1, $2::jsonb, $3::timestamptz, $4, $5, $6, $7, $8) AS id',
    [
      job.task,
      JSON.stringify(job.envelope),
      job.runAt,
      job.jobKey,
      job.jobKeyMode,
      job.queue,
      job.priority,
      PHYSICAL_MAX_ATTEMPTS,
    ],
  );
}
