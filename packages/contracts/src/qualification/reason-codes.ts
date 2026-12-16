import { z } from 'zod';

/**
 * Why a qualification check failed (design §4.6, proposed `QualificationReasonCode`). The design
 * list comes first; the codes after it name the failures of the other §5.6 steps so every denial
 * carries a reason.
 * @proposed
 */
export const QUALIFICATION_REASON_CODES = [
  'ROUTE_DISALLOWS_DISPOSITION',
  'CONTEXT_REVIEW_ROUTE',
  'NON_WAIVABLE_FINDING',
  'CONTAINMENT_NOT_EVIDENCED',
  'CONTAINMENT_WAIVED_NOT_ALLOWED',
  'INDEPENDENT_REVIEW_MISSING',
  'COMPLIANCE_REVIEW_MISSING',
  'RESTRICTED_DISPOSITION_APPROVAL_MISSING',
  'QUALITY_OWNER_UNRESOLVED',
  'CONDITION_CASE_MISSING',
  'VALIDITY_EXCEEDS_POLICY',
  'VALIDITY_UNBOUNDED',
  'CONFLICTING_EFFECTIVE_DISPOSITION',
  'SCOPE_NOT_APPROVED',
  'SCOPE_UNRESOLVED_DIMENSION',
  'SUPPLIER_ONLY_MATCH',
  'UNMAPPED_VALUE',
  'DIMENSION_MISMATCH',
  'REVIEWER_OVERRIDE',
  'TARGET_CANNOT_REPRESENT_RESTRICTION',
  'TARGET_CANNOT_REPRESENT_EXPIRY',
  'TARGET_CANNOT_REPRESENT_SCOPE',
  'READBACK_UNSUPPORTED',
  'ACK_NOT_AUTHORITATIVE',
  'READBACK_MISMATCH',
  'DISPOSITION_TRANSITION_INVALID',
  'VALIDITY_ELAPSED',
  'SANDBOX_RECORD',
  // Added by T13-001 for the remaining §5.6 steps and the gateway.
  'DISPOSITION_NOT_DECIDABLE',
  'UNKNOWN_ROUTE',
  'DECISION_REVISION_CHANGED',
  'SCOPE_MISSING',
  'SCOPE_CHANGED',
  'CONTEXT_INCOMPLETE',
  'CONTEXT_STALE',
  'CONTEXT_CONFLICT',
  'HOLD_ACTIVE',
  'EXECUTION_GATE_UNSATISFIED',
  'CONDITION_OBLIGATION_MISSING',
  'CONDITION_DUE_INVALID',
  'VALIDITY_INVALID',
  'POLICY_MISSING',
  'POLICY_UNSUPPORTED',
  'DECIDER_NOT_INDEPENDENT',
  'DECISION_ALREADY_RECORDED',
  'SUPERSESSION_TARGET_MISMATCH',
  'RECORD_NOT_OPEN',
  'RECORD_NOT_CURRENT',
  'DISPOSITION_MISMATCH',
  'DERIVATION_CHANGED',
  'EXTERNAL_AUTHORITY_NOT_SUPPORTED',
] as const;
export const QualificationReasonCode = z.enum(QUALIFICATION_REASON_CODES);
export type QualificationReasonCode = z.infer<typeof QualificationReasonCode>;

/**
 * The S00 error codes `checkDisposition` answers with (design §4.4 `DispositionCheck.code`), plus
 * `SOD_VIOLATION` for the decider-independence step S13 runs first (S13-DR-030).
 */
export const QUALIFICATION_CHECK_CODES = [
  'SOD_VIOLATION',
  'DISPOSITION_NOT_PERMITTED',
  'DECISION_SUPERSEDED',
  'SCOPE_AMBIGUOUS',
  'CONTEXT_INCOMPLETE',
  'CONTEXT_STALE',
  'CONTEXT_CONFLICT',
  'HOLD_ACTIVE',
  'OBLIGATION_UNSATISFIED',
  'CONFLICT_STALE_REVISION',
  'ADAPTER_CAPABILITY_INSUFFICIENT',
] as const;
export const QualificationCheckCode = z.enum(QUALIFICATION_CHECK_CODES);
export type QualificationCheckCode = z.infer<typeof QualificationCheckCode>;

/** `pos.qualification.reason.<code>`: the message key of a reason (S00 §10 message keys). */
export function qualificationReasonMessageKey(code: QualificationReasonCode): `pos.${string}` {
  return `pos.qualification.reason.${code}`;
}
