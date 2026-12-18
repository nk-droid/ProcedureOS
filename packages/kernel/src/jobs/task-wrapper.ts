import { createHash } from 'node:crypto';
import { performance } from 'node:perf_hooks';
import { DEAD_LETTER_ITEM_AGGREGATE, formatInstant, isErrorCode } from '@procedureos/contracts';
import type {
  AuditEventId,
  Clock,
  CorrelationId,
  DataOrigin,
  Environment,
  ErrorCode,
  Instant,
  PrefixedId,
  TenantId,
  TrustedContext,
  Tx,
} from '@procedureos/contracts';
import type { JobHelpers, Task } from 'graphile-worker';
import type { KernelAuditWriter } from '../audit/writer.js';
import { mapPgError } from '../db/pg-errors.js';
import { untilAborted, withKernelTx } from '../db/tx.js';
import type { Database } from '../db/tx.js';
import { KernelInvariantError } from '../errors/invariant.js';
import { KernelError } from '../errors/kernel-error.js';
import { PermanentError } from '../errors/permanent-error.js';
import { inSpan } from '../telemetry/tracing.js';
import type { KernelSpan } from '../telemetry/tracing.js';
import { backoffProblem, retryDelayMs } from './backoff.js';
import type { RandomSource } from './backoff.js';
import type {
  AnyTaskDefinition,
  DeadLetterItem,
  DeadLetteredItem,
  JobErrorClass,
  PlatformJobContext,
  TenantJobContext,
} from './define-task.js';
import { parseJobEnvelope } from './scheduler.js';
import type { JobEnvelope, JobMeta, KernelJobScheduler } from './scheduler.js';

/**
 * The task wrapper (S02 design §5.9; S02-DR-087, S02-DR-088). Every attempt of a registered task
 * runs through it: it validates the payload, builds the job context from `__pos`, enforces the
 * timeout through an `AbortSignal`, and turns a failure into a new physical job for the next
 * logical attempt (`<baseKey>#a<n+1>`, full-jitter backoff) or a dead-letter hand-off. Graphile
 * sees an error only when that hand-off itself fails, or on shutdown: its physical retry then runs
 * the same logical attempt again.
 */

/** An item as the sink recorded it. */
export type DeadLetterRecord = {
  readonly dlqId: PrefixedId<'dlq'>;
  readonly revision: number;
  /** The item of a failed replay (`item.replayOf`), opened again rather than created. */
  readonly reopened: boolean;
};

/** An item a successful replay resolved. */
export type ResolvedDeadLetter = {
  readonly dlqId: PrefixedId<'dlq'>;
  readonly tenantId: TenantId | null;
  readonly revision: number;
  readonly correlationId: CorrelationId;
  readonly dataOrigin: DataOrigin;
};

/** Where dead-lettered jobs go: `dead_letter_items` (`DeadLetterStore`, S02-DR-094). */
export interface DeadLetterSink {
  /**
   * Records `item` in `tx`: a transaction bound to the item's tenant, or a kernel transaction for
   * platform items. Throwing fails the hand-off, so Graphile retries the job physically.
   */
  deadLetter(tx: Tx, item: DeadLetterItem): Promise<DeadLetterRecord>;
  /**
   * The item an earlier run of the same physical job recorded for `item`'s attempt, or `null`. A
   * worker that dies after the dead-letter transaction commits but before Graphile completes the
   * job leaves it locked; the sweeper releases it and it runs again (S02-DR-093). The wrapper asks
   * on such a re-run only, and then records, audits and hands over nothing a second time (INV-08).
   */
  findRecorded(tx: Tx, item: DeadLetterItem): Promise<DeadLetterRecord | null>;
  /**
   * Resolves the item a replay job (`__pos.dlqId`) replayed, once it succeeded; `null` when the
   * item is no longer `REPLAYING`. Throwing fails the job's completion, so Graphile retries it.
   */
  resolveReplay(
    tx: Tx,
    dlqId: PrefixedId<'dlq'>,
    tenantId: TenantId | null,
    resolvedBy: string,
  ): Promise<ResolvedDeadLetter | null>;
}

export const JOB_ATTEMPT_OUTCOMES = [
  'SUCCEEDED',
  'RETRY_SCHEDULED',
  'DEAD_LETTERED',
  'PHYSICAL_RETRY',
] as const;
export type JobAttemptOutcome = (typeof JOB_ATTEMPT_OUTCOMES)[number];

/** One attempt as it starts; the allow-listed log fields of S02 design §8.1. */
export type JobAttempt = {
  readonly task: string;
  /** Graphile's job ID. */
  readonly jobId: string;
  /** The logical job's key. */
  readonly jobKey: string;
  readonly queue: string | null;
  readonly tenantId: TenantId | null;
  readonly correlationId: CorrelationId;
  readonly attempt: number;
  readonly maxAttempts: number;
  /** From the job's `run_at` to the start of the attempt. */
  readonly pickupDelayMs: number;
};

export type JobAttemptResult = JobAttempt & {
  readonly outcome: JobAttemptOutcome;
  readonly durationMs: number;
  readonly errorClass?: JobErrorClass;
  /** As on the dead-letter item: a catalog code, `TASK_TIMEOUT`, `PERMANENT:<CODE>`. */
  readonly errorCode?: string;
  /** `RETRY_SCHEDULED`: the delay before the next logical attempt. */
  readonly retryDelayMs?: number;
  /** `DEAD_LETTERED`: the item; `SUCCEEDED`: the item the replay resolved. */
  readonly dlqId?: string;
};

/** Per-attempt telemetry (S02 design §8): logs and metrics are the composition's choice. */
export type JobHooks = {
  readonly onAttemptStarted?: (attempt: JobAttempt) => void;
  readonly onAttemptFinished?: (result: JobAttemptResult) => void;
  /**
   * A code defect: a stored job the wrapper cannot run (no kernel envelope, wrong scope), or a
   * statement a violated invariant refused (`pg.rls_violation` for a write naming another tenant).
   */
  readonly onInvariant?: (invariant: string) => void;
};

export type TaskWrapperDeps = {
  readonly db: Database;
  readonly scheduler: KernelJobScheduler;
  readonly audit: KernelAuditWriter;
  readonly deadLetters: DeadLetterSink;
  readonly clock: Clock;
  /** The worker's bound environment type, for job contexts. */
  readonly environment: Environment;
  readonly hooks?: JobHooks;
  /** Jitter source; `Math.random` by default. */
  readonly random?: RandomSource;
};

/** The task timeout fired (S02-DR-088); a transient failure. */
export class TaskTimeoutError extends Error {
  readonly timeoutMs: number;

  constructor(task: string, timeoutMs: number) {
    super(`${task} attempt exceeded ${String(timeoutMs)} ms`);
    this.name = 'TaskTimeoutError';
    this.timeoutMs = timeoutMs;
  }
}

/** The worker is shutting down; Graphile retries the physical job later. */
export class WorkerShutdownError extends Error {
  constructor() {
    super('job aborted by worker shutdown');
    this.name = 'WorkerShutdownError';
  }
}

/**
 * Scheduling the retry, recording the dead letter or resolving the replayed item failed; Graphile
 * retries the physical job.
 */
export class JobHandoffError extends Error {
  constructor(kind: 'retry' | 'dead-letter' | 'resolution', options: { cause: unknown }) {
    super(`job ${kind} hand-off failed`, options);
    this.name = 'JobHandoffError';
  }
}

/** The attempt is over; a late call from a handler that ignored its signal is refused. */
class AttemptFinishedError extends Error {
  constructor() {
    super('job attempt already finished');
    this.name = 'AttemptFinishedError';
  }
}

type Classified = {
  readonly errorClass: JobErrorClass;
  readonly errorCode: string;
  /** For the `SYSTEM` audit row, which takes catalog codes only. */
  readonly auditCode: ErrorCode;
  /** The invariant a statement violated, e.g. `pg.rls_violation`. */
  readonly invariant?: string;
};

/** The Graphile task for `definition`. */
export function wrapTask(definition: AnyTaskDefinition, deps: TaskWrapperDeps): Task {
  return (payload, helpers) => runAttempt(definition, deps, payload, helpers);
}

async function runAttempt(
  definition: AnyTaskDefinition,
  deps: TaskWrapperDeps,
  payload: unknown,
  helpers: JobHelpers,
): Promise<void> {
  const envelope = parseJobEnvelope(payload);
  if (envelope === null) {
    throw defect(deps, 'jobs.invalid_envelope', `${definition.key} job has no kernel envelope`);
  }
  const meta = envelope.__pos;
  // Each attempt is a trace of its own, linked to the span that scheduled the job (§8.3).
  return inSpan(
    'pos.job',
    {
      root: true,
      linkTo: meta.traceparent,
      kind: 'consumer',
      attributes: {
        'pos.task': definition.key,
        'pos.attempt': meta.attempt,
        'pos.correlation_id': meta.correlationId,
      },
    },
    (span) => runTraced(definition, deps, envelope, helpers, span),
  );
}

async function runTraced(
  definition: AnyTaskDefinition,
  deps: TaskWrapperDeps,
  envelope: JobEnvelope,
  helpers: JobHelpers,
  span: KernelSpan,
): Promise<void> {
  const meta = envelope.__pos;
  const tenantId = meta.tenantId as TenantId | null;
  if ((definition.scope === 'TENANT') !== (tenantId !== null)) {
    throw defect(
      deps,
      'jobs.scope_mismatch',
      `${definition.key} job tenant does not fit its scope`,
    );
  }

  const now = deps.clock.now();
  const started = performance.now();
  const attempt: JobAttempt = {
    task: definition.key,
    jobId: helpers.job.id,
    jobKey: meta.baseKey,
    queue: meta.queue,
    tenantId,
    correlationId: meta.correlationId as CorrelationId,
    attempt: meta.attempt,
    maxAttempts: meta.maxAttempts,
    pickupDelayMs: Math.max(0, Date.parse(now) - new Date(helpers.job.run_at).getTime()),
  };
  safely(() => deps.hooks?.onAttemptStarted?.(attempt));
  const finish = (result: Omit<JobAttemptResult, keyof JobAttempt | 'durationMs'>) => {
    const durationMs = Math.round(performance.now() - started);
    span.set({ 'pos.result': result.outcome });
    if (result.outcome !== 'SUCCEEDED') span.fail(result.errorCode ?? result.outcome);
    safely(() => deps.hooks?.onAttemptFinished?.({ ...attempt, durationMs, ...result }));
  };

  const failure = await runHandler(definition, deps, meta, envelope.data, now, helpers);
  if (failure === undefined) {
    const dlqId = meta.dlqId as PrefixedId<'dlq'> | undefined;
    if (dlqId !== undefined) {
      try {
        await resolveReplay(deps, meta, dlqId);
      } catch (cause) {
        finish({
          outcome: 'PHYSICAL_RETRY',
          errorClass: 'TRANSIENT',
          errorCode: mapPgError(cause).code,
        });
        throw new JobHandoffError('resolution', { cause });
      }
    }
    finish({ outcome: 'SUCCEEDED', ...(dlqId === undefined ? {} : { dlqId }) });
    return;
  }
  if (failure instanceof WorkerShutdownError) {
    finish({ outcome: 'PHYSICAL_RETRY', errorClass: 'CRASH', errorCode: 'WORKER_SHUTDOWN' });
    throw failure;
  }

  const classified = classify(failure);
  const { invariant } = classified;
  if (invariant !== undefined) safely(() => deps.hooks?.onInvariant?.(invariant));
  const dead = classified.errorClass === 'PERMANENT' || meta.attempt >= meta.maxAttempts;
  const failedAt = deps.clock.now();
  try {
    if (dead) {
      const record = await deadLetter(
        definition,
        deps,
        meta,
        envelope.data,
        failure,
        classified,
        failedAt,
        // Graphile counts physical attempts: above 1, an earlier run may have committed this.
        helpers.job.attempts > 1,
      );
      finish({ outcome: 'DEAD_LETTERED', ...errorFields(classified), dlqId: record.dlqId });
    } else {
      const delayMs = await retry(definition, deps, meta, envelope.data, failedAt);
      finish({ outcome: 'RETRY_SCHEDULED', ...errorFields(classified), retryDelayMs: delayMs });
    }
  } catch (cause) {
    finish({ outcome: 'PHYSICAL_RETRY', ...errorFields(classified) });
    throw new JobHandoffError(dead ? 'dead-letter' : 'retry', { cause });
  }
}

/** Runs the handler under the attempt's signal; resolves with the failure, if any. */
async function runHandler(
  definition: AnyTaskDefinition,
  deps: TaskWrapperDeps,
  meta: JobMeta,
  data: unknown,
  now: Instant,
  helpers: JobHelpers,
): Promise<unknown> {
  const controller = new AbortController();
  const onShutdown = () => {
    controller.abort(new WorkerShutdownError());
  };
  if (helpers.abortSignal.aborted) onShutdown();
  else helpers.abortSignal.addEventListener('abort', onShutdown, { once: true });
  const timer = setTimeout(() => {
    controller.abort(new TaskTimeoutError(definition.key, meta.timeoutMs));
  }, meta.timeoutMs);
  try {
    const parsed = definition.payload.safeParse(data);
    if (!parsed.success) {
      throw new PermanentError('VALIDATION_FAILED', `${definition.key} payload does not match`);
    }
    const ctx = jobContext(definition, deps, meta, now, controller.signal);
    await untilAborted(definition.handler(ctx, parsed.data), controller.signal);
    return undefined;
  } catch (error) {
    return error;
  } finally {
    clearTimeout(timer);
    helpers.abortSignal.removeEventListener('abort', onShutdown);
    controller.abort(new AttemptFinishedError());
  }
}

function jobContext(
  definition: AnyTaskDefinition,
  deps: TaskWrapperDeps,
  meta: JobMeta,
  now: Instant,
  signal: AbortSignal,
): TenantJobContext | PlatformJobContext {
  const base: PlatformJobContext = {
    task: definition.key,
    jobKey: meta.baseKey,
    attempt: meta.attempt,
    maxAttempts: meta.maxAttempts,
    correlationId: meta.correlationId as CorrelationId,
    causationId: meta.causationId,
    now,
    signal,
  };
  if (meta.tenantId === null) return base;
  const trusted = jobTrustedContext(meta, deps.environment, now);
  return {
    ...base,
    tenantId: trusted.tenantId,
    trusted,
    withTenantTx: (fn, opts = {}) => deps.db.withTenantTx(trusted, { ...opts, signal }, fn),
  };
}

/**
 * `SYSTEM_JOB` on `WORKER` for the job's tenant; the principal is the logical job's key, acting
 * for the user who scheduled it and continuing that user's decision when the job names one.
 */
function jobTrustedContext(meta: JobMeta, environment: Environment, now: Instant): TrustedContext {
  const { onBehalfOf, continuationOf } = meta;
  return {
    tenantId: meta.tenantId as TenantId,
    // A job a sample request scheduled stays in the sample workspace, with its operator.
    workspace: meta.workspace ?? 'LIVE',
    ...(meta.operatorAccountId === undefined
      ? {}
      : { operator: { accountId: meta.operatorAccountId } }),
    // Empty when the job was scheduled outside a request (a kernel transaction).
    installationId: meta.installationId ?? '',
    cloudId: meta.cloudId ?? '',
    environment,
    principal: {
      type: 'SYSTEM_JOB',
      jobKey: meta.baseKey,
      ...(onBehalfOf === undefined ? {} : { onBehalfOf }),
    },
    surface: 'WORKER',
    tokens: { user: false, app: false },
    correlationId: meta.correlationId as CorrelationId,
    ...(meta.causationId === null ? {} : { causationId: meta.causationId }),
    ...(continuationOf === undefined
      ? {}
      : {
          continuationOf: {
            command: continuationOf.command,
            auditEventId: continuationOf.auditEventId as AuditEventId,
            correlationId: continuationOf.correlationId as CorrelationId,
          },
        }),
    locale: 'en',
    timezone: 'UTC',
    receivedAt: now,
  };
}

/** The job's own transaction: its tenant's, or a kernel transaction for platform jobs. */
function inJobTx<T>(deps: TaskWrapperDeps, meta: JobMeta, fn: (tx: Tx) => Promise<T>): Promise<T> {
  if (meta.tenantId === null) return withKernelTx(deps.db, fn);
  return deps.db.withTenantTx(jobTrustedContext(meta, deps.environment, deps.clock.now()), {}, fn);
}

async function retry(
  definition: AnyTaskDefinition,
  deps: TaskWrapperDeps,
  meta: JobMeta,
  data: unknown,
  failedAt: Instant,
): Promise<number> {
  const backoff = backoffProblem(meta.backoff) === null ? meta.backoff : definition.backoff;
  const delayMs = retryDelayMs(meta.attempt, backoff, deps.random);
  const next: JobMeta = {
    ...meta,
    attempt: meta.attempt + 1,
    firstFailedAt: meta.firstFailedAt ?? failedAt,
  };
  const runAt = formatInstant(new Date(Date.parse(failedAt) + delayMs));
  await inJobTx(deps, meta, (tx) =>
    deps.scheduler.reschedule(tx, { task: definition.key, data, meta: next, runAt }),
  );
  return delayMs;
}

/**
 * A replay job succeeded (S02 design §5.10): its item becomes `RESOLVED`, with a `SYSTEM` audit row
 * `kernel.dlq.resolved` (logged instead for platform items).
 */
async function resolveReplay(
  deps: TaskWrapperDeps,
  meta: JobMeta,
  dlqId: PrefixedId<'dlq'>,
): Promise<void> {
  const tenantId = meta.tenantId as TenantId | null;
  await inJobTx(deps, meta, async (tx) => {
    const resolved = await deps.deadLetters.resolveReplay(
      tx,
      dlqId,
      tenantId,
      `job:${meta.baseKey}`,
    );
    if (resolved === null) return;
    await deps.audit.appendSystem(tx, {
      action: 'kernel.dlq.resolved',
      jobKey: meta.baseKey,
      correlationId: meta.correlationId as CorrelationId,
      ...(meta.causationId === null ? {} : { causationId: meta.causationId }),
      aggregate: { type: DEAD_LETTER_ITEM_AGGREGATE, id: dlqId, revision: resolved.revision },
      before: { state: 'REPLAYING', revision: resolved.revision - 1 },
      after: { state: 'RESOLVED', revision: resolved.revision },
      dataOrigin: resolved.dataOrigin,
    });
  });
}

async function deadLetter(
  definition: AnyTaskDefinition,
  deps: TaskWrapperDeps,
  meta: JobMeta,
  data: unknown,
  failure: unknown,
  classified: Classified,
  failedAt: Instant,
  rerun: boolean,
): Promise<DeadLetterRecord> {
  const tenantId = meta.tenantId as TenantId | null;
  const correlationId = meta.correlationId as CorrelationId;
  const replayOf = meta.dlqId as PrefixedId<'dlq'> | undefined;
  const item: DeadLetterItem = {
    sourceKind: 'JOB',
    task: definition.key,
    tenantId,
    jobKey: meta.baseKey,
    payload: data,
    attempts: meta.attempt,
    firstFailedAt: (meta.firstFailedAt as Instant | undefined) ?? failedAt,
    lastFailedAt: failedAt,
    lastErrorCode: classified.errorCode,
    lastErrorClass: classified.errorClass,
    errorFingerprint: errorFingerprint(failure, classified.errorCode),
    correlationId,
    causationId: meta.causationId,
    ...(replayOf === undefined ? {} : { replayOf }),
  };
  return inJobTx(deps, meta, async (tx) => {
    const earlier = rerun ? await deps.deadLetters.findRecorded(tx, item) : null;
    if (earlier !== null) return earlier;
    const described =
      definition.deadLetterItem === undefined ? item : await definition.deadLetterItem(tx, item);
    // The replay link is the kernel's: a task's description cannot drop or change it.
    const linked: DeadLetterItem = replayOf === undefined ? described : { ...described, replayOf };
    const record = await deps.deadLetters.deadLetter(tx, linked);
    const recorded: DeadLetteredItem = { ...linked, ...record };
    // Platform items have no tenant: the writer reports them instead of writing a row.
    await deps.audit.appendSystem(tx, {
      action: record.reopened ? 'kernel.dlq.replayFailed' : deadLetterAction(recorded),
      result: 'ERROR',
      errorCode: classified.auditCode,
      jobKey: meta.baseKey,
      correlationId,
      ...(meta.causationId === null ? {} : { causationId: meta.causationId }),
      aggregate: { type: DEAD_LETTER_ITEM_AGGREGATE, id: record.dlqId, revision: record.revision },
      before: record.reopened ? { state: 'REPLAYING', revision: record.revision - 1 } : null,
      after: { state: 'OPEN', revision: record.revision },
      ...(linked.dataOrigin === undefined ? {} : { dataOrigin: linked.dataOrigin }),
    });
    await definition.onDeadLetter?.(tx, recorded);
    return record;
  });
}

/** The `SYSTEM` audit action of a dead-lettered item (S02 design §4.6). */
function deadLetterAction(item: DeadLetterItem): string {
  switch (item.sourceKind) {
    case 'JOB':
      return 'kernel.job.deadLettered';
    case 'EVENT_DELIVERY':
      return 'kernel.event.deadLettered';
    case 'INBOUND_EVENT':
      return 'kernel.inbound.deadLettered';
  }
}

function classify(error: unknown): Classified {
  if (error instanceof TaskTimeoutError) {
    return { errorClass: 'TIMEOUT', errorCode: 'TASK_TIMEOUT', auditCode: 'INTERNAL_ERROR' };
  }
  if (error instanceof PermanentError) {
    return {
      errorClass: 'PERMANENT',
      errorCode: `PERMANENT:${error.code}`,
      auditCode: isErrorCode(error.code) ? error.code : 'INTERNAL_ERROR',
    };
  }
  // A violated invariant (e.g. a row missing under RLS) does not heal on retry (S02-AC-022).
  if (error instanceof KernelInvariantError) {
    return { errorClass: 'PERMANENT', errorCode: 'INTERNAL_ERROR', auditCode: 'INTERNAL_ERROR' };
  }
  if (error instanceof KernelError) {
    return {
      errorClass: error.retryable ? 'TRANSIENT' : 'PERMANENT',
      errorCode: error.code,
      auditCode: error.code,
    };
  }
  const { code, invariant } = mapPgError(error);
  // A statement refused for a violated invariant, e.g. a write for another tenant under RLS
  // (S02-AC-022), is refused again on every retry.
  if (invariant !== undefined) {
    return { errorClass: 'PERMANENT', errorCode: code, auditCode: code, invariant };
  }
  return { errorClass: 'TRANSIENT', errorCode: code, auditCode: code };
}

function errorFields(classified: Classified) {
  return { errorClass: classified.errorClass, errorCode: classified.errorCode };
}

/** `sha256:` of the error's name, code and top stack frame (S02 design §3.5); no message. */
export function errorFingerprint(error: unknown, code: string): string {
  const name = error instanceof Error ? error.name : typeof error;
  const stack = error instanceof Error ? (error.stack ?? '') : '';
  const frame =
    stack
      .split('\n')
      .map((line) => line.trim())
      .find((line) => line.startsWith('at ')) ?? '';
  const digest = createHash('sha256').update(`${name}\n${code}\n${frame}`).digest('hex');
  return `sha256:${digest}`;
}

function defect(deps: TaskWrapperDeps, invariant: string, message: string): KernelInvariantError {
  safely(() => deps.hooks?.onInvariant?.(invariant));
  return new KernelInvariantError(invariant, message);
}

/** Telemetry must never fail a job. */
function safely(fn: () => void): void {
  try {
    fn();
  } catch {
    // Ignored: hooks only observe.
  }
}
