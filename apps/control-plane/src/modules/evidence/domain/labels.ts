import type { EvidenceAcceptance, EvidenceVerificationMethod } from '@procedureos/contracts';

/**
 * Message keys for the separate fields an evidence item exposes (EVD-003). A UI must never show
 * `SUBMITTED_UNVERIFIED` as "verified": each method has its own label (DCA-05), and the keys carry
 * the method name so a catalog entry cannot be reused for another method.
 */
export const methodLabelKey = (method: EvidenceVerificationMethod): string =>
  `pos.evidence.method.${method}`;

export const acceptanceLabelKey = (acceptance: EvidenceAcceptance): string =>
  `pos.evidence.acceptance.${acceptance}`;

/** Message key of a gate or intake reason code; the dimension of a scope mismatch is not part of it. */
export const reasonLabelKey = (code: string): string =>
  `pos.evidence.reason.${code.split(':')[0] ?? code}`;
