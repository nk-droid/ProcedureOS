import { z } from 'zod';

/**
 * S12 module enums (S12 design §3, §12 P1–P3). Proposed until PRG-CC approves them (T12-001);
 * the S00 §9 enums S12 uses (`EvidenceVerificationMethod`, `EvidenceAcceptance`,
 * `EvidenceCheckResult`) stay in `../enums.ts`.
 */

/** @proposed Kinds of evidence content (design §4.1 `SubmitEvidence`). */
export const EVIDENCE_TYPES = [
  'STRUCTURED_VALUE',
  'ATTESTATION',
  'APPROVAL_RECORD',
  'JIRA_REFERENCE',
  'CONFLUENCE_REFERENCE',
  'DOCUMENT_REFERENCE',
  'DOCUMENT_UPLOAD',
] as const;
export const EvidenceType = z.enum(EVIDENCE_TYPES);
export type EvidenceType = z.infer<typeof EvidenceType>;

/** @proposed Types R1 intake accepts without object storage (PRG-DEC-02: no uploads). */
export const R1_EVIDENCE_TYPES = [
  'STRUCTURED_VALUE',
  'ATTESTATION',
] as const satisfies readonly EvidenceType[];

/** @proposed Why an evidence row exists (design §3.4 `record_kind`). */
export const EVIDENCE_RECORD_KINDS = ['SUBMISSION', 'REPLACEMENT', 'WITHDRAWAL', 'REUSE'] as const;
export const EvidenceRecordKind = z.enum(EVIDENCE_RECORD_KINDS);
export type EvidenceRecordKind = z.infer<typeof EvidenceRecordKind>;

/** @proposed Who or what produced an assessment (design §3.5 `assessment_kind`). */
export const EVIDENCE_ASSESSMENT_KINDS = [
  'AUTOMATED_INTAKE',
  'VERIFIER',
  'REVIEWER',
  'INVALIDATION',
  'REUSE',
  'RECHECK',
] as const;
export const EvidenceAssessmentKind = z.enum(EVIDENCE_ASSESSMENT_KINDS);
export type EvidenceAssessmentKind = z.infer<typeof EvidenceAssessmentKind>;

/** @proposed How much a contract's accepted methods can be trusted (design §2.1 `assurance`). */
export const EvidenceAssurance = z.enum(['LOW', 'STANDARD', 'HIGH']);
export type EvidenceAssurance = z.infer<typeof EvidenceAssurance>;

/** @proposed Whether a human or a source system supplied the evidence. */
export const EvidenceProvenanceClass = z.enum(['USER_PROVIDED', 'AUTHORITATIVE_SOURCE']);
export type EvidenceProvenanceClass = z.infer<typeof EvidenceProvenanceClass>;

/** @proposed The four separate checks every evidence version carries (EVD-003). */
export const EVIDENCE_CHECK_NAMES = ['schema', 'applicability', 'freshness', 'integrity'] as const;
export type EvidenceCheckName = (typeof EVIDENCE_CHECK_NAMES)[number];
