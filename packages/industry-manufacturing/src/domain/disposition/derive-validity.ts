import type { Instant, QualificationReasonCode } from '@procedureos/contracts';

/*
 * Validity of a qualification decision (T13-014, S13-DR-037/038, D-22). The record takes effect at
 * the trusted decision time and ends at the earliest of the policy maximum, the earliest evidence
 * expiry and the requested end; it is never extended. All arithmetic is in UTC milliseconds; a day
 * is 24 hours, so daylight-saving changes never stretch or shrink a validity window.
 */

export const DAY_MS = 86_400_000;

export type ValidityInput = {
  /** Trusted decision time: the record's `effectiveFrom`. */
  readonly at: Instant;
  /** The policy maximum in days; `null` when the policy sets none. */
  readonly maximumValidityDays: number | null;
  /** Earliest expiry of the evidence the decision rests on. */
  readonly evidenceExpiry: Instant | null;
  /** The end the decider asked for, if any. */
  readonly requestedValidUntil: Instant | null;
  /** Whether a record without any bound may stand (no R1 policy allows it). */
  readonly openEnded: boolean;
};

export type ValidityBound = 'POLICY_MAXIMUM' | 'EVIDENCE_EXPIRY' | 'REQUESTED' | 'NONE';

export type Validity =
  | {
      readonly ok: true;
      readonly effectiveFrom: Instant;
      readonly validUntil: Instant | null;
      /** Which input set the end; ties name the first in this order. */
      readonly boundBy: ValidityBound;
    }
  | {
      readonly ok: false;
      readonly reason: Extract<
        QualificationReasonCode,
        'VALIDITY_EXCEEDS_POLICY' | 'VALIDITY_INVALID' | 'VALIDITY_UNBOUNDED'
      >;
    };

const ms = (instant: Instant) => Date.parse(instant);
const instant = (millis: number) => new Date(millis).toISOString() as Instant;

/** Derives `effectiveFrom` and `validUntil`; never later than the policy maximum. */
export function deriveValidity(input: ValidityInput): Validity {
  const from = ms(input.at);
  const maximum =
    input.maximumValidityDays === null ? null : from + input.maximumValidityDays * DAY_MS;
  const requested = input.requestedValidUntil === null ? null : ms(input.requestedValidUntil);
  if (requested !== null && requested <= from) return { ok: false, reason: 'VALIDITY_INVALID' };
  if (requested !== null && maximum !== null && requested > maximum) {
    return { ok: false, reason: 'VALIDITY_EXCEEDS_POLICY' };
  }
  const evidence = input.evidenceExpiry === null ? null : ms(input.evidenceExpiry);
  // Evidence that has already expired cannot support a decision taking effect now.
  if (evidence !== null && evidence <= from) return { ok: false, reason: 'VALIDITY_INVALID' };

  const bounds: [ValidityBound, number | null][] = [
    ['POLICY_MAXIMUM', maximum],
    ['EVIDENCE_EXPIRY', evidence],
    ['REQUESTED', requested],
  ];
  let boundBy: ValidityBound = 'NONE';
  let until: number | null = null;
  for (const [bound, value] of bounds) {
    if (value !== null && (until === null || value < until)) {
      until = value;
      boundBy = bound;
    }
  }
  if (until === null && !input.openEnded) return { ok: false, reason: 'VALIDITY_UNBOUNDED' };
  return {
    ok: true,
    effectiveFrom: input.at,
    validUntil: until === null ? null : instant(until),
    boundBy,
  };
}

/** `at + duration`, capped at `cap`. */
export function addCapped(at: Instant, durationMs: number, cap: Instant | null): Instant {
  const end = ms(at) + durationMs;
  return instant(cap === null ? end : Math.min(end, ms(cap)));
}

export const instantMillis = ms;
export const instantOf = instant;
