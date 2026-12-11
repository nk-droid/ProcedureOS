import type {
  CorrelationId,
  DataOrigin,
  Instant,
  JobBackoff,
  PrefixedId,
  TenantId,
  TrustedContext,
  Tx,
} from '@procedureos/contracts';
import { z } from 'zod';
import type { Isolation } from '../db/tx.js';
import { DEFAULT_JOB_BACKOFF, backoffProblem } from './backoff.js';

/**
 * Background tasks (S02 design §4.2, S02-DR-085–088). A module declares each task once with
 * {@link defineTask}; the worker's runner executes every registered task through the task wrapper
 * (logical attempts, timeouts, dead-lettering), and the scheduler accepts jobs for registered tasks
 * only.
 */

export const TASK_SCOPES = ['TENANT', 'PLATFORM'] as const;
/** `TENANT` jobs run for one tenant (RLS-bound transactions); `PLATFORM` jobs for none. */
export type TaskScope = (typeof TASK_SCOPES)[number];

/** e.g. `integration.dispatch`; at most 128 characters. */
export const TASK_KEY_PATTERN = /^[a-z][a-z0-9-]*(\.[a-z0-9-]+)+$/;
/** Built from IDs: printable ASCII without spaces or `#` (reserved for retry keys). */
export const JOB_KEY_PATTERN = /^[\x21\x22\x24-\x7e]{1,200}$/;
/** Named queues for serialization (S02-DR-091). */
export const QUEUE_NAME_PATTERN = /^[A-Za-z0-9][A-Za-z0-9:._-]{0,127}$/;

export const DEFAULT_MAX_ATTEMPTS = 10;
/** Upper bound of logical attempts; `kernel.cancel_job` looks for retry keys up to `#a25`. */
export const MAX_JOB_ATTEMPTS = 25;
export const DEFAULT_TASK_TIMEOUT_MS = 60_000;
export const MIN_TASK_TIMEOUT_MS = 100;
export const MAX_TASK_TIMEOUT_MS = 900_000;
export const MIN_JOB_PRIORITY = -1000;
export const MAX_JOB_PRIORITY = 1000;
/** JSON bytes of a job payload (S02-DR-085). */
export const JOB_PAYLOAD_MAX_BYTES = 32_768;

/** What every task handler receives (S02 design §4.2). */
export interface JobContext {
  readonly task: string;
  /** The logical job's key: the scheduled `jobKey`, or a generated one for unkeyed jobs. */
  readonly jobKey: string;
  /** Logical attempt, from 1 (S02-DR-087). */
  readonly attempt: number;
  readonly maxAttempts: number;
  /** Of the request or event that scheduled the job; every retry keeps it. */
  readonly correlationId: CorrelationId;
  readonly causationId: string | null;
  /** The kernel clock at the start of this attempt. */
  readonly now: Instant;
  /** Aborted at the task timeout and on worker shutdown; handlers stop their I/O when it fires. */
  readonly signal: AbortSignal;
}

/** Options for a transaction a task opens. */
export type JobTxOptions = {
  readonly isolation?: Isolation;
  /** `statement_timeout`; default 5,000 ms, at most 30,000. */
  readonly timeoutMs?: number;
};

/** A `TENANT` task's context: a `SYSTEM_JOB` principal on the `WORKER` surface. */
export interface TenantJobContext extends JobContext {
  readonly tenantId: TenantId;
  readonly trusted: TrustedContext;
  /**
   * A short tenant transaction as {@link TenantJobContext.trusted}; external I/O belongs between
   * transactions. It aborts with {@link JobContext.signal}: the connection is released at once even
   * if the callback ignores the signal.
   */
  withTenantTx<T>(fn: (tx: Tx) => Promise<T>, opts?: JobTxOptions): Promise<T>;
}

/** A `PLATFORM` task's context. Kernel platform tasks reach the database themselves. */
export type PlatformJobContext = JobContext;

export type JobContextFor<S extends TaskScope> = S extends 'TENANT'
  ? TenantJobContext
  : PlatformJobContext;

/** How a failed attempt is classified on its dead-letter item (S02 design §3.5). */
export type JobErrorClass = 'TRANSIENT' | 'PERMANENT' | 'TIMEOUT' | 'CRASH';

/**
 * A job handed to the dead-letter queue (S02-DR-094), stored as a `dead_letter_items` row
 * (`DeadLetterStore`). `JOB` items carry the task payload as scheduled; a task may describe its
 * item further with {@link TaskSpec.deadLetterItem}, as event deliveries do (`EVENT_DELIVERY`,
 * S02 design §5.8) and processors of inbound events should (`INBOUND_EVENT`, with
 * `inboundDeadLetterItem`).
 */
export type DeadLetterItem = DeadLetterItemBase &
  (
    | { readonly sourceKind: 'JOB' }
    | {
        readonly sourceKind: 'EVENT_DELIVERY';
        readonly consumerKey: string;
        readonly outboxEventId: PrefixedId<'obx'>;
      }
    | {
        readonly sourceKind: 'INBOUND_EVENT';
        /** The ledger row the job processed; it is marked `DEAD_LETTERED` with the item. */
        readonly inboundEventId: PrefixedId<'ibe'>;
      }
  );

/** A dead-letter item as recorded, for {@link TaskSpec.onDeadLetter}. */
export type DeadLetteredItem = DeadLetterItem & {
  readonly dlqId: PrefixedId<'dlq'>;
  readonly revision: number;
  /** A replay of the item failed again: the item was reopened rather than created. */
  readonly reopened: boolean;
};

/** What every dead-letter item records. */
export type DeadLetterItemBase = {
  readonly task: string;
  /** `null`: a platform item, visible to operators only. */
  readonly tenantId: TenantId | null;
  /** The logical job's key (see {@link JobContext.jobKey}). */
  readonly jobKey: string;
  /** Stored as `original_payload` (≤ 32 KiB): what a replay needs. */
  readonly payload: unknown;
  /** Logical attempts consumed. */
  readonly attempts: number;
  readonly firstFailedAt: Instant;
  readonly lastFailedAt: Instant;
  /** A catalog code, `TASK_TIMEOUT` or `PERMANENT:<CODE>`. */
  readonly lastErrorCode: string;
  readonly lastErrorClass: JobErrorClass;
  /** `sha256:` of error name, code and top stack frame; never the message. */
  readonly errorFingerprint: string;
  readonly correlationId: CorrelationId;
  readonly causationId: string | null;
  /** Default `LIVE`; deliveries take the event's. */
  readonly dataOrigin?: DataOrigin;
  /**
   * Set when the failed job was a replay of this item (`__pos.dlqId`): the item is reopened
   * instead of a new one being created (S02 design §5.10).
   */
  readonly replayOf?: PrefixedId<'dlq'>;
};

/** What a module declares; {@link defineTask} validates it and applies defaults. */
export type TaskSpec<P extends z.ZodType, S extends TaskScope> = {
  readonly key: string;
  /** Validated when scheduled and again when the job runs. */
  readonly payload: P;
  readonly scope: S;
  /** Logical attempts; default 10, at most 25. */
  readonly maxAttempts?: number;
  readonly backoff?: JobBackoff;
  /** Per attempt; default 60 s, at most 15 min (S02-DR-088). */
  readonly timeoutMs?: number;
  /** Named queue, or one derived from the payload (e.g. per run). */
  readonly queue?: string | ((payload: z.output<P>) => string);
  handler(ctx: JobContextFor<S>, payload: z.output<P>): Promise<void>;
  /**
   * Describes the dead-letter item in the dead-letter transaction before it is recorded, e.g. with
   * a copy of the data the payload refers to (S02 design §5.8). Receives the `JOB` item the
   * wrapper built. Throwing fails the hand-off: Graphile retries the job physically.
   */
  deadLetterItem?(tx: Tx, item: DeadLetterItem): Promise<DeadLetterItem>;
  /**
   * Runs in the dead-letter transaction after the item is recorded, e.g. to emit the owner's domain
   * event (S02-DR-094); also when a replay of the item fails again (`item.reopened`). Throwing
   * fails the hand-off: Graphile retries the job physically.
   */
  onDeadLetter?(tx: Tx, item: DeadLetteredItem): Promise<void>;
};

/** A validated task with defaults applied. Frozen. */
export type TaskDefinition<P extends z.ZodType = z.ZodType, S extends TaskScope = TaskScope> = {
  readonly key: string;
  readonly payload: P;
  readonly scope: S;
  readonly maxAttempts: number;
  readonly backoff: JobBackoff;
  readonly timeoutMs: number;
  /** The task's named queue for `payload`, if it declares one. */
  queueFor(payload: z.output<P>): string | undefined;
  handler(ctx: JobContextFor<S>, payload: z.output<P>): Promise<void>;
  deadLetterItem?(tx: Tx, item: DeadLetterItem): Promise<DeadLetterItem>;
  onDeadLetter?(tx: Tx, item: DeadLetteredItem): Promise<void>;
};

/** Any registered task. */
export type AnyTaskDefinition = TaskDefinition;

/** A task definition is invalid; raised while composing the process. */
export class TaskDefinitionError extends Error {
  readonly task: string;

  constructor(task: string, problem: string) {
    super(`task ${task}: ${problem}`);
    this.name = 'TaskDefinitionError';
    this.task = task;
  }
}

/** A problem with a logical attempt limit, or `null`. */
export function maxAttemptsProblem(value: number): string | null {
  return Number.isInteger(value) && value >= 1 && value <= MAX_JOB_ATTEMPTS
    ? null
    : `maxAttempts must be an integer from 1 to ${String(MAX_JOB_ATTEMPTS)}`;
}

/** A problem with a per-attempt timeout, or `null`. */
export function timeoutProblem(value: number): string | null {
  return Number.isInteger(value) && value >= MIN_TASK_TIMEOUT_MS && value <= MAX_TASK_TIMEOUT_MS
    ? null
    : `timeoutMs must be an integer from ${String(MIN_TASK_TIMEOUT_MS)} to ${String(MAX_TASK_TIMEOUT_MS)}`;
}

/**
 * Declares a task once (S02 design §4.2). Throws {@link TaskDefinitionError} for an invalid key,
 * schema, scope, limit, backoff or queue.
 */
export function defineTask<P extends z.ZodType, S extends TaskScope>(
  spec: TaskSpec<P, S>,
): TaskDefinition<P, S> {
  const key = spec.key;
  const fail = (problem: string) => new TaskDefinitionError(key, problem);
  if (typeof key !== 'string' || key.length > 128 || !TASK_KEY_PATTERN.test(key)) {
    throw fail('key must look like module.task (lowercase, dot-separated, at most 128 characters)');
  }
  if (!(spec.payload instanceof z.ZodType)) throw fail('payload must be a Zod schema');
  if (!(TASK_SCOPES as readonly string[]).includes(spec.scope)) {
    throw fail('scope must be TENANT or PLATFORM');
  }
  if (typeof spec.handler !== 'function') throw fail('handler must be a function');
  if (spec.onDeadLetter !== undefined && typeof spec.onDeadLetter !== 'function') {
    throw fail('onDeadLetter must be a function');
  }
  if (spec.deadLetterItem !== undefined && typeof spec.deadLetterItem !== 'function') {
    throw fail('deadLetterItem must be a function');
  }
  const maxAttempts = spec.maxAttempts ?? DEFAULT_MAX_ATTEMPTS;
  const attemptsProblem = maxAttemptsProblem(maxAttempts);
  if (attemptsProblem !== null) throw fail(attemptsProblem);
  const timeoutMs = spec.timeoutMs ?? DEFAULT_TASK_TIMEOUT_MS;
  const timeoutIssue = timeoutProblem(timeoutMs);
  if (timeoutIssue !== null) throw fail(timeoutIssue);
  const backoff = spec.backoff ?? DEFAULT_JOB_BACKOFF;
  const backoffIssue = backoffProblem(backoff);
  if (backoffIssue !== null) throw fail(backoffIssue);
  const queue = spec.queue;
  if (typeof queue === 'string' && !QUEUE_NAME_PATTERN.test(queue)) {
    throw fail('queue must be a queue name');
  }
  if (queue !== undefined && typeof queue !== 'string' && typeof queue !== 'function') {
    throw fail('queue must be a queue name or a function of the payload');
  }

  return Object.freeze({
    key,
    payload: spec.payload,
    scope: spec.scope,
    maxAttempts,
    backoff: Object.freeze({ baseMs: backoff.baseMs, capMs: backoff.capMs }),
    timeoutMs,
    queueFor: (payload: z.output<P>) =>
      typeof queue === 'function' ? queue.call(spec, payload) : queue,
    handler: spec.handler.bind(spec),
    ...(spec.deadLetterItem === undefined
      ? {}
      : { deadLetterItem: spec.deadLetterItem.bind(spec) }),
    ...(spec.onDeadLetter === undefined ? {} : { onDeadLetter: spec.onDeadLetter.bind(spec) }),
  });
}

/**
 * Every task the process knows (S02-DR-085). Filled while composing the process, then sealed; the
 * scheduler and the runner look tasks up by key. Api and worker roles compose the same registry so
 * that a job scheduled by one runs on the other.
 */
export class TaskRegistry {
  readonly #definitions = new Map<string, AnyTaskDefinition>();
  #sealed = false;

  register(definition: AnyTaskDefinition): this {
    if (this.#sealed) throw new TaskDefinitionError(definition.key, 'the registry is sealed');
    if (!Object.isFrozen(definition)) {
      throw new TaskDefinitionError(definition.key, 'use defineTask() to declare tasks');
    }
    if (this.#definitions.has(definition.key)) {
      throw new TaskDefinitionError(definition.key, 'is already registered');
    }
    this.#definitions.set(definition.key, definition);
    return this;
  }

  /** Ends registration; called once composition is complete. */
  seal(): this {
    this.#sealed = true;
    return this;
  }

  get sealed(): boolean {
    return this.#sealed;
  }

  get(key: string): AnyTaskDefinition | undefined {
    return this.#definitions.get(key);
  }

  /** Task keys in code-unit order. */
  keys(): readonly string[] {
    return Object.freeze([...this.#definitions.keys()].sort());
  }

  definitions(): readonly AnyTaskDefinition[] {
    return Object.freeze(this.keys().flatMap((key) => this.#definitions.get(key) ?? []));
  }
}
