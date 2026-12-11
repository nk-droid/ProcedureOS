import { AGGREGATE_NAME_PATTERN, CONTINUATIONS } from '@procedureos/contracts';
import type {
  AuditEventInput,
  AuditKind,
  AuditRefs,
  AuthzDecision,
  EventRegistry,
  IdGenerator,
  Instant,
  JobSpec,
  OutboxEventInput,
  StateRef,
  TrustedContext,
  Tx,
} from '@procedureos/contracts';
import type { AggregateLockRegistry } from '../db/aggregate-locks.js';
import { KernelInvariantError } from '../errors/invariant.js';
import type { FlagSnapshot } from '../flags/snapshot.js';
import type { KernelJobScheduler, PreparedJob } from '../jobs/scheduler.js';
import { StageRejection } from './rejection.js';

/** An aggregate locked in the command's transaction, with the revision read under the lock. */
export type LockedAggregate = {
  readonly aggregate: string;
  readonly id: string;
  readonly revision: number;
};

/** An event as a handler emits it; `occurredAt` defaults to the command's `now`. */
export type HandlerEvent = Omit<OutboxEventInput, 'occurredAt' | 'tenantId'> & {
  readonly occurredAt?: Instant;
};

/** A state change the command made; one `TRANSITION` audit row (S02-DR-023). */
export type HandlerTransition = {
  readonly aggregate: { readonly type: string; readonly id: string };
  /** `null` when the command created the aggregate. */
  readonly before: StateRef | null;
  readonly after: StateRef;
  /** Audit action; default: the command name. */
  readonly action?: string;
  readonly refs?: AuditRefs;
};

export type ScheduleOptions = {
  /**
   * The command the job runs to carry out this controlled decision, e.g. `applyMigration`: an entry
   * of `CONTINUATIONS` for the command's permission (S03-DR-044). The job then continues the
   * decision's `COMMAND` audit event, acting for the deciding user.
   */
  readonly continuation?: string;
};

/**
 * What a command handler may use (S02 design §4.2, S02-DR-021/022). Handlers do no external I/O:
 * external work is scheduled as jobs. Time comes from the command's single `now`. Events, state
 * transitions, jobs and audit rows are collected and written by the kernel at S13, in the same
 * transaction, after the handler returns; calls after that throw.
 */
export interface HandlerContext {
  readonly trusted: TrustedContext;
  readonly tx: Tx;
  readonly now: Instant;
  readonly ids: IdGenerator;
  readonly flags: FlagSnapshot;
  /** Aborted at the request deadline; the transaction ends with it. */
  readonly signal: AbortSignal;
  /** The S9 decision; `null` for `AUTHENTICATED_ONLY` commands. */
  readonly authz: AuthzDecision | null;
  /** Aggregates locked at S11 (`expected`) or through `lock`, keyed `<aggregate>:<id>`. */
  readonly locked: ReadonlyMap<string, LockedAggregate>;
  /**
   * Locks one more aggregate through its registered lock: every row a handler updates must be
   * locked in the transaction (S02-DR-021). Absent in the tenant → `NOT_FOUND`.
   */
  lock(aggregate: string, id: string): Promise<LockedAggregate>;
  /** An event for the outbox; its type and data are validated now. */
  emit(event: HandlerEvent): void;
  /** A state transition, audited as `TRANSITION`. */
  transition(transition: HandlerTransition): void;
  /**
   * A job enqueued with the command (S02-DR-085): validated now, so a bad spec fails the handler;
   * if enqueueing fails the whole command rolls back (E-14). `tenantId` defaults to the caller's.
   */
  schedule(job: JobSpec, options?: ScheduleOptions): void;
  /** A module audit row (`TRANSITION`, `SYSTEM`, `ADMIN`, `READ`, `SECURITY`). */
  audit(entry: AuditEventInput): void;
}

/** `revisions`: new revision per changed aggregate, keyed `<aggregate>:<id>`. */
export type HandlerResult<R> = {
  readonly result: R;
  readonly revisions: Readonly<Record<string, number>>;
  /** `true` answers 202 Accepted: the command started work that finishes later. */
  readonly accepted?: boolean;
};

/** A validated job and the continuation it carries, if any. */
export type CollectedJob = {
  readonly job: PreparedJob;
  readonly continuation: string | undefined;
};

/** What a handler asked the kernel to write at S13. */
export type HandlerEffects = {
  readonly events: readonly OutboxEventInput[];
  readonly transitions: readonly HandlerTransition[];
  readonly audits: readonly AuditEventInput[];
  readonly jobs: readonly CollectedJob[];
};

export type HandlerContextInput = {
  readonly command: {
    readonly name: string;
    /** `undefined` for `AUTHENTICATED_ONLY`. */
    readonly permission: string | undefined;
    readonly controlled: boolean;
  };
  readonly trusted: TrustedContext;
  readonly tx: Tx;
  readonly now: Instant;
  readonly ids: IdGenerator;
  readonly flags: FlagSnapshot;
  readonly signal: AbortSignal;
  readonly authz: AuthzDecision | null;
  /** Revisions locked at S11, keyed `<aggregate>:<id>`. */
  readonly locked: ReadonlyMap<string, number>;
  readonly locks: Pick<AggregateLockRegistry, 'lock'>;
  readonly events: EventRegistry;
  readonly jobs: Pick<KernelJobScheduler, 'prepare'>;
};

/** A handler context and the effects it collects; `close()` ends collection. */
export type HandlerScope = {
  readonly context: HandlerContext;
  readonly effects: HandlerEffects;
  close(): void;
};

const KERNEL_KINDS: readonly AuditKind[] = ['COMMAND', 'REJECTION'];

const lockKey = (aggregate: string, id: string) => `${aggregate}:${id}`;

function lockedFrom(revisions: ReadonlyMap<string, number>): Map<string, LockedAggregate> {
  const locked = new Map<string, LockedAggregate>();
  for (const [key, revision] of revisions) {
    const at = key.indexOf(':');
    locked.set(key, { aggregate: key.slice(0, at), id: key.slice(at + 1), revision });
  }
  return locked;
}

/**
 * Opens the S12 handler context of one command attempt. Effects are checked as they are recorded
 * and throw `KernelInvariantError` for code defects (unknown event, invalid data, bad job spec).
 */
export function openHandlerContext(input: HandlerContextInput): HandlerScope {
  const { command, trusted, tx } = input;
  const locked = lockedFrom(input.locked);
  const events: OutboxEventInput[] = [];
  const transitions: HandlerTransition[] = [];
  const audits: AuditEventInput[] = [];
  const jobs: CollectedJob[] = [];
  let open = true;

  const collecting = (what: string): void => {
    if (!open) {
      throw new KernelInvariantError(
        'pipeline.handler_context_closed',
        `${command.name} called ${what} after its handler returned`,
      );
    }
  };

  const context: HandlerContext = {
    trusted,
    tx,
    now: input.now,
    ids: input.ids,
    flags: input.flags,
    signal: input.signal,
    authz: input.authz,
    locked,

    async lock(aggregate, id) {
      collecting('lock');
      const row = await input.locks.lock(tx, aggregate, id);
      if (row === null) {
        throw new StageRejection('S12', 'NOT_FOUND', { reason: 'LOCK_NOT_FOUND' });
      }
      const entry: LockedAggregate = { aggregate, id, revision: row.revision };
      locked.set(lockKey(aggregate, id), entry);
      return entry;
    },

    emit(event) {
      collecting('emit');
      const key = `${event.eventType}@${String(event.schemaVersion)}`;
      const definition = input.events.get(key);
      if (definition === undefined) {
        throw new KernelInvariantError('outbox.unknown_event', `${key} is not a registered event`);
      }
      if (!definition.data.safeParse(event.data).success) {
        throw new KernelInvariantError('outbox.invalid_event', `${key} data does not match`);
      }
      events.push({ ...event, occurredAt: event.occurredAt ?? input.now });
    },

    transition(change) {
      collecting('transition');
      if (!AGGREGATE_NAME_PATTERN.test(change.aggregate.type)) {
        throw new KernelInvariantError(
          'pipeline.invalid_transition',
          `${command.name} declared a transition of an invalid aggregate type`,
        );
      }
      transitions.push(change);
    },

    schedule(job, options = {}) {
      collecting('schedule');
      const spec = job.tenantId === undefined ? { ...job, tenantId: trusted.tenantId } : job;
      if (spec.tenantId !== trusted.tenantId) {
        throw new KernelInvariantError(
          'jobs.tenant_mismatch',
          `${job.task} names a tenant other than the command's`,
        );
      }
      const prepared = input.jobs.prepare(spec);
      const { continuation } = options;
      if (
        continuation !== undefined &&
        (!command.controlled ||
          !CONTINUATIONS.some(
            (c) => c.command === continuation && c.permission === command.permission,
          ))
      ) {
        throw new KernelInvariantError(
          'pipeline.invalid_continuation',
          `${command.name} may not schedule a continuation ${continuation}`,
        );
      }
      jobs.push({ job: prepared, continuation });
    },

    audit(entry) {
      collecting('audit');
      if (KERNEL_KINDS.includes(entry.kind)) {
        throw new KernelInvariantError('audit.kernel_kind', `${entry.kind} rows are kernel-only`);
      }
      audits.push(entry);
    },
  };

  return {
    context,
    effects: { events, transitions, audits, jobs },
    close() {
      open = false;
    },
  };
}
