/**
 * Audit event types (S02 design §3.4 and §4.2; AUD-001–003). The kernel writes `COMMAND` and
 * `REJECTION` rows itself; modules append the other kinds through `AuditWriter`.
 */
import type { ErrorCode } from './errors.js';
import type { Sha256 } from './hash.js';
import type { PrefixedId } from './ids.js';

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
