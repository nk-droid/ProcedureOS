import { z } from 'zod';
import { ClauseReviewStatus, GroundingClass } from '../enums.js';
import { zId, zInstant } from '../validation/index.js';
import { zClrId, zClsId, zSnpId, zSrcId } from './ids.js';
import {
  CLAUSE_RATIONALE_MAX_LENGTH,
  CLAUSE_SUGGESTIONS_MAX,
  CLAUSE_TARGETS_MAX,
  LEDGER_SNAPSHOT_IDS_MAX,
  SOURCE_LIMITS,
} from './limits.js';
import { zClauseAnchor } from './clause.js';
import { zSha256 } from './snapshot.js';

/**
 * The coverage ledger (IF-13; S04 design §3.4, §4.1, §4.2, §5.3, §5.11; S04-DR-060–069). The
 * ledger records reviewed coverage of identified clauses only; it never claims completeness.
 * `ClauseReviewStatus` is the canonical enum of S00 architecture §9 (exported from the root).
 */

/** A decided status: anything but `UNREVIEWED`. */
export const DecidedClauseReviewStatus = ClauseReviewStatus.exclude(['UNREVIEWED']);
export type DecidedClauseReviewStatus = z.infer<typeof DecidedClauseReviewStatus>;

export const CLAUSE_TARGET_KINDS = [
  'RULE',
  'OBLIGATION',
  'INSTRUCTION',
  'NODE',
  'EVIDENCE_CONTRACT',
  'CONTEXT_FACT',
  'ROLE',
] as const;
export const ClauseTargetKind = z.enum(CLAUSE_TARGET_KINDS);
export type ClauseTargetKind = z.infer<typeof ClauseTargetKind>;

/** A draft PDL element a clause maps to (`origin: 'REVIEWER'` when returned with text). */
export const ClauseTarget = z.strictObject({
  kind: ClauseTargetKind,
  elementKey: z.string().min(1).max(128),
  pdlPath: z.string().min(1).max(512).optional(),
});
export type ClauseTarget = z.infer<typeof ClauseTarget>;

export const CLAUSE_SUGGESTION_ORIGINS = ['AI_SUGGESTION', 'AUTHOR_DRAFT'] as const;

/** A proposal from S07/S08; it never changes a decision (S04-DR-066). */
export const ClauseSuggestion = z.strictObject({
  status: DecidedClauseReviewStatus,
  targets: z.array(ClauseTarget).max(CLAUSE_TARGETS_MAX),
  origin: z.enum(CLAUSE_SUGGESTION_ORIGINS),
  extractionItemId: zId('exi').optional(),
  groundingClass: GroundingClass.optional(),
  suggestedByAccountId: z.string().max(128).optional(),
  suggestedAt: zInstant,
  note: z.string().max(500).optional(),
});
export type ClauseSuggestion = z.infer<typeof ClauseSuggestion>;

export const CARRY_FORWARD_STATES = ['NONE', 'SUGGESTED', 'ACCEPTED'] as const;
export const CarryForwardState = z.enum(CARRY_FORWARD_STATES);
export type CarryForwardState = z.infer<typeof CarryForwardState>;

const count = z.number().int().min(0).max(1_000_000);

export const OpenCoverageLedgerInput = z.strictObject({
  procedureId: zId('prc'),
  snapshotIds: z.array(zSnpId).min(1).max(LEDGER_SNAPSHOT_IDS_MAX),
});
export type OpenCoverageLedgerInput = z.infer<typeof OpenCoverageLedgerInput>;

export const OpenCoverageLedgerResult = z.strictObject({
  created: count,
  existing: count,
  ledgerRevision: count,
});
export type OpenCoverageLedgerResult = z.infer<typeof OpenCoverageLedgerResult>;

export const ProposeClauseMappingsInput = z.strictObject({
  procedureId: zId('prc'),
  suggestions: z
    .array(z.strictObject({ clauseId: zClsId, suggestion: ClauseSuggestion }))
    .min(1)
    .max(CLAUSE_SUGGESTIONS_MAX),
});
export type ProposeClauseMappingsInput = z.infer<typeof ProposeClauseMappingsInput>;

export const ProposeClauseMappingsResult = z.strictObject({ updated: count });
export type ProposeClauseMappingsResult = z.infer<typeof ProposeClauseMappingsResult>;

/** The status/target/rationale matrix is checked by the server (S04-DR-061). */
export const RecordClauseReviewInput = z.strictObject({
  reviewId: zClrId,
  status: DecidedClauseReviewStatus,
  material: z.boolean(),
  targets: z.array(ClauseTarget).max(CLAUSE_TARGETS_MAX),
  rationale: z.string().max(CLAUSE_RATIONALE_MAX_LENGTH).optional(),
  reviewItemId: zId('rvi').optional(),
  draftId: zId('drf').optional(),
});
export type RecordClauseReviewInput = z.infer<typeof RecordClauseReviewInput>;

export const RecordClauseReviewResult = z.strictObject({
  reviewId: zClrId,
  revision: z.number().int().min(1).max(Number.MAX_SAFE_INTEGER),
  status: DecidedClauseReviewStatus,
});
export type RecordClauseReviewResult = z.infer<typeof RecordClauseReviewResult>;

export const AcceptCarriedForwardReviewsInput = z.strictObject({
  procedureId: zId('prc'),
  snapshotId: zSnpId,
  reviewIds: z.union([
    z.array(zClrId).min(1).max(SOURCE_LIMITS.clauses),
    z.literal('ALL_SUGGESTED'),
  ]),
});
export type AcceptCarriedForwardReviewsInput = z.infer<typeof AcceptCarriedForwardReviewsInput>;

export const AcceptCarriedForwardReviewsResult = z.strictObject({
  accepted: count,
  skipped: z
    .array(z.strictObject({ reviewId: zClrId, reason: z.string().max(64) }))
    .max(SOURCE_LIMITS.clauses),
});
export type AcceptCarriedForwardReviewsResult = z.infer<typeof AcceptCarriedForwardReviewsResult>;

export const PublicationBlockerQuery = z.strictObject({
  procedureId: zId('prc'),
  snapshotIds: z.array(zSnpId).min(1).max(LEDGER_SNAPSHOT_IDS_MAX),
  draftElementKeys: z.array(z.string().min(1).max(128)).max(10_000),
});
export type PublicationBlockerQuery = z.infer<typeof PublicationBlockerQuery>;

export const PUBLICATION_BLOCKER_CODES = [
  'CLAUSE_UNREVIEWED',
  'CLAUSE_UNRESOLVED',
  'CLAUSE_MAPPING_DANGLING',
  'LEDGER_NOT_OPENED',
] as const;
export const PUBLICATION_WARNING_CODES = [
  'CLAUSE_NONMATERIAL_UNRESOLVED',
  'SOURCE_NEWER_VERSION_DETECTED',
  'SOURCE_SYNC_DEGRADED',
] as const;

const statusCounts = z.strictObject({
  UNREVIEWED: count,
  MAPPED_RULE: count,
  MAPPED_OBLIGATION: count,
  MAPPED_INSTRUCTION: count,
  UNRESOLVED: count,
  OUT_OF_SCOPE: count,
  material: count,
  total: count,
});

export const PublicationBlockerResult = z.strictObject({
  blocked: z.boolean(),
  blockers: z
    .array(
      z.strictObject({
        code: z.enum(PUBLICATION_BLOCKER_CODES),
        clauseId: zClsId.optional(),
        anchor: zClauseAnchor.optional(),
        snapshotId: zSnpId,
        reviewId: zClrId.optional(),
        elementKey: z.string().max(128).optional(),
      }),
    )
    .max(LEDGER_SNAPSHOT_IDS_MAX * SOURCE_LIMITS.clauses),
  warnings: z
    .array(
      z.strictObject({
        code: z.enum(PUBLICATION_WARNING_CODES),
        clauseId: zClsId.optional(),
        sourceId: zSrcId.optional(),
      }),
    )
    .max(LEDGER_SNAPSHOT_IDS_MAX * SOURCE_LIMITS.clauses),
  counts: statusCounts,
  ledgerRevision: count,
  ledgerHash: zSha256,
  identifiedClausesOnly: z.literal(true),
  coverageDisclaimerKey: z.string().max(128),
});
export type PublicationBlockerResult = z.infer<typeof PublicationBlockerResult>;
