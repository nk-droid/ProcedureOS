import type {
  CurrentRecordView,
  DecisionAuthorityMode,
  DispositionDerivation,
  Instant,
  QualificationReasonCode,
} from '@procedureos/contracts';
import { instantMillis } from './derive-validity.js';

/*
 * Conflict and supersession rules (design §5.6 step 12, S13-DR-039/045/051, T13-017). At most one
 * effective live record exists per scope identity and authority mode. A new decision replaces the
 * current record when that record no longer overlaps it (expired, ended, revoked), or when the
 * decider names it explicitly as the record to supersede; otherwise it conflicts. Sandbox records
 * never conflict with live ones. The database's exclusion constraint backs these rules.
 */

export type ConflictInput = {
  readonly current: CurrentRecordView | null;
  readonly supersedesRecordId: string | null;
  readonly decisionId: string;
  readonly decisionRevision: number;
  readonly authorityMode: DecisionAuthorityMode;
  readonly sandbox: boolean;
  /** The new record's interval. */
  readonly effectiveFrom: Instant;
  readonly validUntil: Instant | null;
};

export type ConflictOutcome =
  | { readonly ok: true; readonly supersede: DispositionDerivation['supersede'] }
  | { readonly ok: false; readonly reasons: readonly QualificationReasonCode[] };

const NOT_EFFECTIVE = new Set(['EXPIRED', 'REVOKED']);

/** The end of a record's effective interval; `Infinity` when open. */
export function effectiveEnd(record: CurrentRecordView): number {
  const end = record.effectiveUntil ?? record.validUntil;
  return end === null ? Number.POSITIVE_INFINITY : instantMillis(end);
}

/** Whether a record's effective interval overlaps `[from, until)`. */
export function overlaps(record: CurrentRecordView, from: Instant, until: Instant | null): boolean {
  if (NOT_EFFECTIVE.has(record.disposition)) return false;
  const newEnd = until === null ? Number.POSITIVE_INFINITY : instantMillis(until);
  return instantMillis(record.effectiveFrom) < newEnd && instantMillis(from) < effectiveEnd(record);
}

export function resolveConflict(input: ConflictInput): ConflictOutcome {
  const current =
    input.current !== null &&
    input.current.sandbox === input.sandbox &&
    input.current.authorityMode === input.authorityMode
      ? input.current
      : null;
  if (current === null) {
    return input.supersedesRecordId === null
      ? { ok: true, supersede: null }
      : { ok: false, reasons: ['SUPERSESSION_TARGET_MISMATCH'] };
  }
  if (
    current.decisionId === input.decisionId &&
    current.decisionRevision === input.decisionRevision
  ) {
    return { ok: false, reasons: ['DECISION_ALREADY_RECORDED'] };
  }
  if (input.supersedesRecordId !== null && input.supersedesRecordId !== current.recordId) {
    return { ok: false, reasons: ['SUPERSESSION_TARGET_MISMATCH'] };
  }
  const from = instantMillis(input.effectiveFrom);
  const currentFrom = instantMillis(current.effectiveFrom);
  const supersede = (effectiveUntil: Instant) => ({
    ok: true as const,
    supersede: { recordId: current.recordId, expectedRevision: current.revision, effectiveUntil },
  });
  if (!overlaps(current, input.effectiveFrom, input.validUntil)) {
    // Ended already: keep a recorded end; otherwise end it where it stopped being effective.
    if (current.effectiveUntil !== null) return supersede(current.effectiveUntil);
    const end = effectiveEnd(current) <= from ? current.validUntil : null;
    const until = end ?? input.effectiveFrom;
    return supersede(instantMillis(until) < currentFrom ? current.effectiveFrom : until);
  }
  if (input.supersedesRecordId === current.recordId && from >= currentFrom) {
    return supersede(input.effectiveFrom);
  }
  return { ok: false, reasons: ['CONFLICTING_EFFECTIVE_DISPOSITION'] };
}
