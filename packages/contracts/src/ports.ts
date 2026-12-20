/**
 * Kernel ports (S00 §15 and §19.4; S02 design §4.2). Pure types only: implementations live in
 * `@procedureos/kernel`, so pure packages receive time and IDs through these interfaces.
 */
import type {
  AuditEventId,
  AuditEventInput,
  AuditFilter,
  AuditObjectRef,
  AuditPage,
} from './audit.js';
import type { TrustedContext } from './context.js';
import type { DataOrigin } from './enums.js';
import type { PageRequest } from './envelopes.js';
import type { EventAggregate } from './events.js';
import type { CapabilityMap } from './iam/capabilities.js';
import type { AuthzDecision } from './iam/decision.js';
import type { AuthzFacts } from './iam/facts.js';
import type { PermissionKey } from './iam/permissions.js';
import type { ResourceRef } from './iam/resource.js';
import type { ResolvedPrincipals } from './iam/role-mapping.js';
import type { CorrelationId, IdPrefix, PrefixedId, TenantId } from './ids.js';
import type { Instant } from './time.js';

declare const TxBrand: unique symbol;

/**
 * An open database transaction (S02-DR-051). Opaque outside `@procedureos/kernel`: module code
 * receives one from the kernel and passes it back to kernel APIs; it cannot open, commit or query
 * through it directly.
 */
export type Tx = { readonly [TxBrand]: true };

/** Time source (S02-DR-113). An instance never returns an instant earlier than a previous one. */
export interface Clock {
  now(): Instant;
}

/** Prefixed ULID source (S02-DR-114). */
export interface IdGenerator {
  /** `<prefix>_<ULID>`; IDs from one instance are strictly increasing. */
  next<P extends IdPrefix>(prefix: P): PrefixedId<P>;
  /** Same as {@link IdGenerator.next} with the ULID timestamp bound to `at`. */
  nextAt<P extends IdPrefix>(prefix: P, at: Instant): PrefixedId<P>;
}

/**
 * Row lock for one aggregate type (S02-DR-020, PA-S02-04). Registered by the aggregate's owner;
 * the kernel provides a generic `(table, id, revision)` implementation.
 */
export interface AggregateLock {
  /** Registry name, `^[a-z][a-z0-9_]{1,63}$`; unique across modules. */
  readonly aggregate: string;
  /** `SELECT … FOR UPDATE` with the tenant predicate; `null` when absent in this tenant. */
  lock(tx: Tx, id: string): Promise<{ readonly revision: number } | null>;
}

/** Appends audit events in the caller's transaction (S00 §15, S02-DR-071). */
export interface AuditWriter {
  append(tx: Tx, input: AuditEventInput): Promise<AuditEventId>;
}

/**
 * Reads audit events for timelines and audit queries (S02-DR-074, PA-S02-04; consumed by S12).
 * Results belong to the transaction's tenant, come in `(occurredAt, seq)` order and are paged with
 * signed cursors bound to the method, tenant, principal and arguments. Nothing is filtered by
 * permission: callers authorize first and decide what reaches a client.
 */
export interface AuditReader {
  /** Events whose aggregate is `aggregate`. */
  byAggregate(tx: Tx, aggregate: AuditObjectRef, page?: PageRequest): Promise<AuditPage>;
  byCorrelation(tx: Tx, correlationId: CorrelationId, page?: PageRequest): Promise<AuditPage>;
  byExecution(tx: Tx, executionId: PrefixedId<'run'>, page?: PageRequest): Promise<AuditPage>;
  query(tx: Tx, filter: AuditFilter, page?: PageRequest): Promise<AuditPage>;
}

/** One event as its producer supplies it; the writer fills in the rest (S02-DR-080). */
export type OutboxEventInput = {
  readonly eventType: string;
  readonly schemaVersion: number;
  readonly aggregate: EventAggregate;
  readonly data: unknown;
  /** The handler's single `now`. */
  readonly occurredAt: Instant;
  /** Cross-check only: must equal the transaction's tenant (E-07). */
  readonly tenantId?: TenantId;
  /** Default `<aggregate.type>:<aggregate.id>`. */
  readonly partitionKey?: string;
  /** Default `LIVE`. */
  readonly dataOrigin?: DataOrigin;
  /** Demo namespace for non-LIVE data. */
  readonly namespace?: string;
};

/**
 * Makes domain events durable in the caller's transaction (S00 §15, S02-DR-080): validates each
 * against the event registry, assigns its `obx_` ID and takes tenant, correlation and causation
 * from the transaction. A rollback discards them with the state change.
 */
export interface OutboxWriter {
  enqueue(tx: Tx, event: OutboxEventInput): Promise<PrefixedId<'obx'>>;
}

/** What a job key does to a pending job with the same key (S02-DR-085; Graphile `job_key_mode`). */
export type JobKeyMode = 'replace' | 'preserve_run_at' | 'unsafe_dedupe';

/** Logical retry delays: `random(0, min(capMs, baseMs·2^(n−1)))`, at least 1 s (S02-DR-087). */
export type JobBackoff = { readonly baseMs: number; readonly capMs: number };

/**
 * A job to run once the scheduling transaction commits (S02-DR-085). The payload is checked against
 * the task's schema and must stay within 32 KiB of JSON; correlation and causation are taken from
 * the transaction.
 */
export type JobSpec<P = unknown> = {
  /** A registered task key, e.g. `integration.dispatch`. */
  readonly task: string;
  readonly payload: P;
  /** Required for `TENANT` tasks and equal to the transaction's tenant; absent for platform tasks. */
  readonly tenantId?: TenantId;
  /** Not before this instant; an instant in the past runs at once. */
  readonly runAt?: Instant;
  /** One pending job per key and tenant; built from IDs, without `#`, at most 200 characters. */
  readonly jobKey?: string;
  /** Default `replace`. */
  readonly jobKeyMode?: JobKeyMode;
  /** Logical attempts; default 10 or the task's, at most 25. */
  readonly maxAttempts?: number;
  /** Lower runs first; -1000 to 1000. */
  readonly priority?: number;
  /** Jobs in one named queue run one at a time, in order (S02-DR-091). */
  readonly queue?: string;
  readonly backoff?: JobBackoff;
  /** Per-attempt timeout; default 60 s, at most 15 min (S02-DR-088). */
  readonly timeoutMs?: number;
};

/**
 * Durable background jobs, enqueued in the caller's transaction so they commit or roll back with
 * its state change (S00 §15, S02-DR-085, S02-DR-086).
 */
export interface JobScheduler {
  /** Enqueues `job` in `tx`; an unknown task, invalid or oversize payload or wrong tenant throws. */
  schedule(tx: Tx, job: JobSpec): Promise<void>;
  /**
   * Removes the pending job with `jobKey` in the transaction's tenant, including its scheduled
   * retries (PA-S02-03). `false` when no such job is pending or when it is running: a running job
   * is never cancelled, its handler re-checks state.
   */
  cancel(tx: Tx, jobKey: string): Promise<boolean>;
}

/** Installation coordinates from a verified FIT (S02-DR-007). */
export type TenantResolverKey = {
  readonly cloudId: string;
  /** Environment ARI or ID exactly as the FIT carries it. */
  readonly environmentId: string;
  readonly installationId: string;
};

/**
 * The rest of a verified request that resolution may need: S03 provisions an unknown
 * installation lazily (S03-DR-005) and records who and what triggered it.
 */
export type TenantResolutionRequest = {
  /** The request's context without its tenant (correlation, principal, environment type). */
  readonly context: Omit<TrustedContext, 'tenantId'>;
  /** FIT `app.id`, the app ARI. */
  readonly appId: string;
  /** FIT module type such as `jira:globalPage`, when the token names one. */
  readonly moduleType: string | null;
};

/**
 * Maps an installation to its tenant (S02-DR-007, PA-S02-04; S03 implements with IF-08). `null`
 * means the installation is not bound to an active tenant. Throwing means the answer is unknown:
 * the kernel fails closed with `DEPENDENCY_UNAVAILABLE`.
 */
export interface TenantResolver {
  resolve(key: TenantResolverKey, request: TenantResolutionRequest): Promise<TenantId | null>;
}

/** Where the kernel runs an authorization check (S03-DR-034/048). */
export type AuthorizationScope = {
  /** The caller's transaction for `ctx.tenantId`. */
  readonly tx: Tx;
  /** The command is a controlled decision even when its permission is not. */
  readonly controlled: boolean;
  /**
   * The answer is only a hint for a read (a "can I decide this now?" affordance in a read-only
   * transaction): a controlled permission is evaluated from the cached policy, with no `FOR SHARE`
   * lock. The command that acts still authorizes as a controlled decision.
   */
  readonly advisory?: true;
};

/**
 * Authorization (S00 §15, IF-09; semantics owned by S03). The kernel calls `authorize` at S9 with
 * a 2 s budget; a thrown error or timeout fails closed as `DEPENDENCY_UNAVAILABLE`.
 */
export interface AuthorizationService {
  /**
   * A controlled check reads the current policy in `scope.tx` under a share lock, so a revocation
   * that commits first is always seen (S03-DR-048); without a scope it fails. Other checks may use
   * a policy cached for up to 5 s.
   */
  authorize(
    ctx: TrustedContext,
    action: PermissionKey,
    resource: ResourceRef,
    facts?: AuthzFacts,
    scope?: AuthorizationScope,
  ): Promise<AuthzDecision>;
  /**
   * Pass the caller's `tx` from inside one (here and in `resolveRoleMapping`): a request that holds
   * a connection and waits for a second one starves the pool as soon as enough of them run at once.
   */
  getMyCapabilities(
    ctx: TrustedContext,
    resources: readonly ResourceRef[],
    request?: { readonly tx?: Tx },
  ): Promise<CapabilityMap>;
  /** `at` is the trusted clock value of the caller (S03-DR-038). */
  resolveRoleMapping(
    ctx: TrustedContext,
    mappingKey: string,
    at: Instant,
  ): Promise<ResolvedPrincipals>;
}
