import { z } from 'zod';
import { EvidenceAcceptance, EvidenceCheckResult, EvidenceVerificationMethod } from '../enums.js';
import { ExpectedDecisionRevisions } from '../runtime/commands.js';
import { zId, zJsonValue, zSafeText } from '../validation/index.js';
import { zEvidenceContractRef } from './contract.js';
import { zEvidenceReasonCode } from './reason-codes.js';

/*
 * Evidence commands (S12 design §4.1, T12-001). R1 publishes `submitEvidence`,
 * `recordEvidenceAssessment` and `requestEvidenceVerification`; `replaceEvidence`,
 * `withdrawEvidence`, the upload commands and the dossier export are deferred (PRG-DEC-02).
 * Payloads are strict, so a client-supplied scope, acceptance or identity field fails
 * `VALIDATION_FAILED` (E1). Revisions travel in `expectedRevisions` (S10-DR-063/064).
 */

const zFields = z
  .record(z.string().max(64), zJsonValue({ maxBytes: 8 * 1024 }))
  .refine((fields) => Object.keys(fields).length <= 64, 'At most 64 fields');

/** R1 content types: structured values and attestations. Reference types arrive with R2 verifiers. */
export const SubmitEvidenceContent = z.discriminatedUnion('type', [
  z.strictObject({ type: z.literal('STRUCTURED_VALUE'), fields: zFields }),
  z.strictObject({
    type: z.literal('ATTESTATION'),
    statement: zSafeText(4000, { min: 1 }),
    fields: zFields.optional(),
  }),
]);
export type SubmitEvidenceContent = z.output<typeof SubmitEvidenceContent>;

export const SubmitEvidencePayload = z.strictObject({
  runId: zId('run'),
  obligationId: zId('obl'),
  /** The step collecting the evidence: `evidence.submit` is authorized against it (S03). */
  stepId: zId('stp'),
  expectedRevisions: ExpectedDecisionRevisions,
  /** Must equal the contract the obligation pinned. */
  contractRef: zEvidenceContractRef,
  content: SubmitEvidenceContent,
});
export type SubmitEvidencePayload = z.output<typeof SubmitEvidencePayload>;

export const EvidenceChecks = z.strictObject({
  schema: EvidenceCheckResult,
  applicability: EvidenceCheckResult,
  freshness: EvidenceCheckResult,
  integrity: EvidenceCheckResult,
});
export type EvidenceChecks = z.output<typeof EvidenceChecks>;

export const EvidenceGateSummary = z.strictObject({
  satisfied: z.boolean(),
  reasonCodes: z.array(zEvidenceReasonCode).max(32),
});
export type EvidenceGateSummary = z.output<typeof EvidenceGateSummary>;

export const EvidenceSubmissionResult = z.strictObject({
  evidenceId: zId('evd'),
  lineageId: zId('evd'),
  versionNo: z.number().int().min(1),
  intakeAssessmentId: zId('eva'),
  checks: EvidenceChecks,
  verificationMethod: EvidenceVerificationMethod,
  acceptance: EvidenceAcceptance,
  reasonCodes: z.array(zEvidenceReasonCode).max(32),
  gate: EvidenceGateSummary,
});
export type EvidenceSubmissionResult = z.output<typeof EvidenceSubmissionResult>;

export const RecordEvidenceAssessmentPayload = z.strictObject({
  evidenceId: zId('evd'),
  obligationId: zId('obl'),
  expectedRevisions: ExpectedDecisionRevisions,
  method: z.literal('HUMAN_ATTESTED'),
  acceptance: z.enum(['ACCEPTED', 'REJECTED']),
  statement: zSafeText(4000, { min: 1 }),
  reasonCodes: z.array(zEvidenceReasonCode).max(16).optional(),
  reason: zSafeText(2000).optional(),
});
export type RecordEvidenceAssessmentPayload = z.output<typeof RecordEvidenceAssessmentPayload>;

export const RecordEvidenceAssessmentResult = z.strictObject({
  assessmentId: zId('eva'),
  /** The run the evidence belongs to; it names the run on the command's audit row (AUD-003). */
  runId: zId('run'),
  acceptance: EvidenceAcceptance,
  checks: EvidenceChecks,
  method: EvidenceVerificationMethod,
  gate: EvidenceGateSummary,
});
export type RecordEvidenceAssessmentResult = z.output<typeof RecordEvidenceAssessmentResult>;

export const RequestEvidenceVerificationPayload = z.strictObject({
  evidenceId: zId('evd'),
  obligationId: zId('obl'),
  verifierKey: z.string().min(1).max(128).optional(),
});
export type RequestEvidenceVerificationPayload = z.output<
  typeof RequestEvidenceVerificationPayload
>;

export const RequestEvidenceVerificationResult = z.strictObject({
  assessmentId: zId('eva'),
  /** The run the evidence belongs to; it names the run on the command's audit row (AUD-003). */
  runId: zId('run'),
  method: EvidenceVerificationMethod,
  outcome: z.enum(['CONFIRMED', 'CONTRADICTED', 'NOT_FOUND', 'UNABLE']),
});
export type RequestEvidenceVerificationResult = z.output<typeof RequestEvidenceVerificationResult>;

/** Aggregate name evidence commands use in the envelope's `expected` (lineage id, version number). */
export const EVIDENCE_AGGREGATE = 'evidence' as const;

export const EVIDENCE_COMMANDS = {
  submitEvidence: {
    permission: 'evidence.submit',
    payload: SubmitEvidencePayload,
    result: EvidenceSubmissionResult,
  },
  recordEvidenceAssessment: {
    permission: 'evidence.assess',
    payload: RecordEvidenceAssessmentPayload,
    result: RecordEvidenceAssessmentResult,
  },
  requestEvidenceVerification: {
    permission: 'evidence.assess',
    payload: RequestEvidenceVerificationPayload,
    result: RequestEvidenceVerificationResult,
  },
} as const;
export type EvidenceCommandName = keyof typeof EVIDENCE_COMMANDS;
