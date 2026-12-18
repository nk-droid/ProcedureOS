/**
 * Audit event types (S02 design §3.4 and §4.2; AUD-001–003). The kernel writes `COMMAND` and
 * `REJECTION` rows itself; modules append the other kinds through `AuditWriter` and read them
 * back through `AuditReader`.
 */
import type { AgentKind, PrincipalType, Surface } from './context.js';
import type { DataOrigin } from './enums.js';
import type { Page } from './envelopes.js';
import type { ErrorCode } from './errors.js';
import type { Sha256 } from './hash.js';
import type { CorrelationId, PrefixedId, TenantId } from './ids.js';
import type { Instant } from './time.js';

export const AUDIT_KINDS = [
  'COMMAND',
  'TRANSITION',
  'REJECTION',
  'SYSTEM',
  'ADMIN',
  'READ',
  'SECURITY',
] as const;
export type AuditKind = (typeof AUDIT_KINDS)[number];

/** Kinds a module may append; `COMMAND` and `REJECTION` are kernel-only. */
export type ModuleAuditKind = Exclude<AuditKind, 'COMMAND' | 'REJECTION'>;

export const AUDIT_RESULTS = ['SUCCEEDED', 'REJECTED', 'ERROR'] as const;
export type AuditResult = (typeof AUDIT_RESULTS)[number];

export type AuditEventId = PrefixedId<'aud'>;

/** Aggregate state before or after a change (§3.4.1); `state` is an enum value or `ABSENT`. */
export type StateRef = {
  readonly state: string;
  readonly revision: number;
  readonly hash?: Sha256;
};

export type AuditRefs = {
  readonly executionId?: PrefixedId<'run'>;
  readonly procedureId?: PrefixedId<'prc'>;
  readonly procedureVersionId?: PrefixedId<'pv'>;
  /** Decisions, deviations, waivers and other subjects; at most 16. */
  readonly subjects?: readonly { readonly type: string; readonly id: string }[];
};

export type AuditEventInput = {
  readonly kind: ModuleAuditKind;
  /** `^[a-z][a-zA-Z0-9]*(\.[a-zA-Z0-9]+)*$`, at most 128 characters. */
  readonly action: string;
  /** Default `SUCCEEDED`; any other result needs `errorCode`. */
  readonly result?: AuditResult;
  readonly errorCode?: ErrorCode;
  readonly aggregate?: { readonly type: string; readonly id: string; readonly revision?: number };
  /** `null` for creation. */
  readonly before?: StateRef | null;
  readonly after?: StateRef;
  readonly refs?: AuditRefs;
  /** Validated against the schema registered for `action` (at most 8 KiB). */
  readonly payload?: unknown;
};

/** An aggregate, or a subject such as a decision, deviation or waiver. */
export type AuditObjectRef = { readonly type: string; readonly id: string };

/** The principal of an audit event as stored in its `principal_*` columns. */
export type AuditPrincipalView = {
  readonly type: PrincipalType;
  /** The accountId for users and agents, `APP:<reason>` or `SYSTEM_JOB:<jobKey>`. */
  readonly ref: string;
  /** The accountId a `SYSTEM_JOB` continues for. */
  readonly onBehalfOf: string | null;
  readonly agent: AgentKind | null;
  readonly toolKey: string | null;
};

/**
 * One stored audit event as `AuditReader` returns it (S02 design §3.4); absent values are `null`.
 * Nothing is filtered by permission: callers decide what reaches a client.
 */
export type AuditEventView = {
  readonly id: AuditEventId;
  /** Insert order as a decimal `bigint`; orders events with the same `occurredAt`. */
  readonly seq: string;
  readonly tenantId: TenantId;
  readonly occurredAt: Instant;
  readonly recordedAt: Instant;
  readonly kind: AuditKind;
  readonly action: string;
  readonly result: AuditResult;
  readonly errorCode: ErrorCode | null;
  /** The pipeline stage of a `REJECTION`, `S2`–`S14`. */
  readonly rejectionStage: string | null;
  readonly principal: AuditPrincipalView;
  readonly surface: Surface;
  readonly controlled: boolean;
  /** The authorization record of a `COMMAND` (IAM-007). */
  readonly evaluatedPrincipal: string | null;
  readonly authzPolicyVersionId: string | null;
  readonly viaDelegationId: string | null;
  /** Reason codes only. */
  readonly authzReasons: readonly string[] | null;
  readonly command: string | null;
  readonly commandId: string | null;
  readonly aggregate: (AuditObjectRef & { readonly revision: number | null }) | null;
  readonly before: StateRef | null;
  readonly after: StateRef | null;
  readonly refs: {
    readonly executionId: PrefixedId<'run'> | null;
    readonly procedureId: PrefixedId<'prc'> | null;
    readonly procedureVersionId: PrefixedId<'pv'> | null;
    readonly subjects: readonly AuditObjectRef[];
  };
  readonly correlationId: CorrelationId;
  readonly causationId: string | null;
  readonly requestHash: Sha256 | null;
  /** Paths and codes only. */
  readonly fieldErrors: readonly { readonly path: string; readonly code: string }[] | null;
  readonly payload: unknown;
  /** `<action>@<n>` when `payload` is not `null`. */
  readonly payloadSchema: string | null;
  readonly dataOrigin: DataOrigin;
  readonly namespace: string | null;
  /** The real account operating a sample persona; sample tenants only. */
  readonly operatorRef?: string;
  readonly eventHash: Sha256;
};

/**
 * Filters for `AuditReader.query` (S02-DR-074). An event must match every filter given; a list
 * matches any of its values. Omit a filter instead of passing an empty list.
 */
export type AuditFilter = {
  readonly aggregate?: AuditObjectRef;
  readonly correlationId?: CorrelationId;
  readonly executionId?: PrefixedId<'run'>;
  readonly procedureId?: PrefixedId<'prc'>;
  readonly procedureVersionId?: PrefixedId<'pv'>;
  /** As stored: an accountId, `APP:<reason>` or `SYSTEM_JOB:<jobKey>`. */
  readonly principalRef?: string;
  readonly actions?: readonly string[];
  readonly kinds?: readonly AuditKind[];
  readonly results?: readonly AuditResult[];
  readonly errorCodes?: readonly ErrorCode[];
  /** Inclusive. */
  readonly occurredFrom?: Instant;
  /** Exclusive. */
  readonly occurredUntil?: Instant;
  /** Events that list this subject, e.g. `{ type: 'decision', id }`. */
  readonly subject?: AuditObjectRef;
};

/**
 * Which part of a query's range the hot audit store answered (S02-DR-150). Nothing is archived in
 * R1, so `archivedBefore` is always `null`. From R2 it is set when the range reaches archived
 * months: events before it are in the archive, not in the page.
 */
export type AuditCoverage = { readonly archivedBefore: Instant | null };

/** One page of audit events in `(occurredAt, seq)` order. */
export type AuditPage = Page<AuditEventView> & { readonly coverage: AuditCoverage };
