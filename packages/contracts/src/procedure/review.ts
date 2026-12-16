import { z } from 'zod';
import { ApprovalOutcome, ProcedureLifecycleState } from '../enums.js';
import { zId, zInstant, zKey, zSafeText } from '../validation/index.js';
import { ApplicabilityCondition } from './applicability.js';
import { ApprovalIndependence } from './enums.js';
import { GateResult } from './gates.js';
import { zAccountId, zHashString, zRationale, zReleaseNotes, zSemver } from './shared.js';

/** The review policy of a version, snapshotted at submission (S09-DR-022/023). */
export const ReviewPolicy = z.strictObject({
  minApprovals: z.number().int().min(1).max(10),
  requireIndependentReviewer: z.boolean(),
  requiredReviewerRoleKeys: z.array(zKey).max(10),
  publisherMayBeContributor: z.boolean(),
  /** R2. */
  materialChangeSecondReviewer: z.boolean().optional(),
  /** R2. */
  reviewExpiryDays: z.number().int().min(1).max(365).optional(),
});
export type ReviewPolicy = z.output<typeof ReviewPolicy>;

export const DEFAULT_REVIEW_POLICY: ReviewPolicy = {
  minApprovals: 1,
  requireIndependentReviewer: true,
  requiredReviewerRoleKeys: [],
  publisherMayBeContributor: false,
};

export const ReviewAnnotation = z.strictObject({
  id: z.string().min(1).max(64),
  anchor: z.strictObject({
    nodeId: z.string().min(1).max(128).optional(),
    jsonPointer: z.string().min(1).max(512).optional(),
    clauseId: z.string().min(1).max(64).optional(),
  }),
  text: zSafeText(4_000, { min: 1 }),
  severity: z.enum(['COMMENT', 'CONCERN', 'BLOCKING']),
  createdAt: zInstant,
});
export type ReviewAnnotation = z.output<typeof ReviewAnnotation>;

export const ReviewAnnotationInput = ReviewAnnotation.omit({ id: true, createdAt: true });
export type ReviewAnnotationInput = z.output<typeof ReviewAnnotationInput>;

export const SubmitProcedureForReviewPayload = z.strictObject({
  draftId: zId('drf'),
  semver: zSemver,
  releaseNotes: zReleaseNotes,
  effectivity: z.strictObject({
    effectiveFrom: z.discriminatedUnion('mode', [
      z.strictObject({ mode: z.literal('AT_PUBLICATION') }),
      z.strictObject({ mode: z.literal('FIXED'), at: zInstant }),
    ]),
    effectiveUntil: zInstant.optional(),
  }),
  applicability: ApplicabilityCondition,
  requestedReviewerAccountIds: z.array(zAccountId).max(10).optional(),
  changeReviewId: zId('chg').optional(),
});
export type SubmitProcedureForReviewPayload = z.output<typeof SubmitProcedureForReviewPayload>;

export const SubmitProcedureForReviewResult = z.strictObject({
  versionId: zId('pv'),
  candidateHash: zHashString,
  state: z.literal('IN_REVIEW'),
  reviewPolicy: ReviewPolicy,
  gateResults: z.array(GateResult).max(32),
});
export type SubmitProcedureForReviewResult = z.output<typeof SubmitProcedureForReviewResult>;

export const WithdrawProcedureSubmissionPayload = z.strictObject({
  versionId: zId('pv'),
  reason: zRationale.optional(),
});
export type WithdrawProcedureSubmissionPayload = z.output<
  typeof WithdrawProcedureSubmissionPayload
>;

export const WithdrawProcedureSubmissionResult = z.strictObject({
  versionId: zId('pv'),
  draftId: zId('drf'),
  state: z.literal('DRAFT'),
});
export type WithdrawProcedureSubmissionResult = z.output<typeof WithdrawProcedureSubmissionResult>;

export const RecordProcedureReviewPayload = z.strictObject({
  versionId: zId('pv'),
  candidateHash: zHashString,
  outcome: ApprovalOutcome,
  rationale: zRationale.optional(),
  annotations: z.array(ReviewAnnotationInput).max(500).optional(),
});
export type RecordProcedureReviewPayload = z.output<typeof RecordProcedureReviewPayload>;

export const RecordProcedureReviewResult = z.strictObject({
  approvalId: zId('pap'),
  counted: z.boolean(),
  independence: ApprovalIndependence,
  versionState: ProcedureLifecycleState,
  policyProgress: z.strictObject({
    counted: z.number().int().min(0).max(100),
    required: z.number().int().min(1).max(100),
    missingRoleKeys: z.array(zKey).max(10),
  }),
});
export type RecordProcedureReviewResult = z.output<typeof RecordProcedureReviewResult>;

export const AddReviewAnnotationPayload = z.strictObject({
  reviewId: zId('prv'),
  annotation: ReviewAnnotationInput,
});
export type AddReviewAnnotationPayload = z.output<typeof AddReviewAnnotationPayload>;
