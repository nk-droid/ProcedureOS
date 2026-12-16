import { z } from 'zod';

/**
 * Evidence reason codes (S12 design §4, §5.3–5.4). Stable: clients key labels and `nextAction` on
 * them. `SCOPE_DIMENSION_MISMATCH:<dim>` is a family; the dimension follows the colon.
 * @proposed until PRG-CC approves them (T12-001).
 */
export const EVIDENCE_REASON_CODES = [
  // Intake
  'SCHEMA_FIELD_MISSING',
  'SCHEMA_FIELD_INVALID',
  'SCHEMA_FIELD_UNKNOWN',
  'TYPE_NOT_ACCEPTED',
  'CONTRACT_NOT_PINNED',
  'ISSUER_NOT_ALLOWED',
  'DOCUMENT_VERSION_MISMATCH',
  'EXPIRED',
  'EXPIRY_MISSING',
  'EXPIRING_TOO_SOON',
  'STALE_OBSERVATION',
  'INTEGRITY_HASH_MISSING',
  'SCOPE_UNRESOLVED',
  // Gate
  'NOT_EVIDENCE_BOUND',
  'NO_EVIDENCE',
  'ACCEPTANCE_PENDING',
  'ACCEPTANCE_REJECTED',
  'ACCEPTANCE_INVALIDATED',
  'METHOD_NOT_ACCEPTABLE',
  'SCOPE_CHANGED',
  'CONTRACT_MISMATCH',
  'INSUFFICIENT_ACCEPTED',
  'OBLIGATION_REQUIRES_REVIEW',
  'CONTRACT_NOT_REGISTERED',
  // Assessment
  'REVIEWER_ACCEPTED',
  'REVIEWER_REJECTED',
  'VERIFICATION_DEFERRED',
  'SOURCE_CONFIRMED',
] as const;
export type EvidenceReasonCode = (typeof EVIDENCE_REASON_CODES)[number];

export const SCOPE_MISMATCH_PREFIX = 'SCOPE_DIMENSION_MISMATCH:';

/** A catalog code or a `SCOPE_DIMENSION_MISMATCH:<dimension>` code. */
export const EVIDENCE_REASON_CODE_PATTERN = new RegExp(
  `^(?:${EVIDENCE_REASON_CODES.join('|')}|SCOPE_DIMENSION_MISMATCH:[a-z][a-zA-Z0-9_.-]{0,63})$`,
);
export const zEvidenceReasonCode = z.string().max(96).regex(EVIDENCE_REASON_CODE_PATTERN);
