import type {
  DraftingFallbackReason,
  DraftingReviewItemKind,
  DraftingRunStatus,
} from '@procedureos/contracts';
import type { MessageId } from '../../app/i18n/messages.js';

/** Plain words for the drafter's enums. Literal ids, so the catalog lint sees every key used. */
export const FALLBACK_COPY: Readonly<Record<DraftingFallbackReason, MessageId>> = {
  REQUESTED: 'pos.drafting.fallback.requested',
  AI_NOT_CONFIGURED: 'pos.drafting.fallback.aiNotConfigured',
  DAILY_CAP_REACHED: 'pos.drafting.fallback.dailyCapReached',
  PROVIDER_FAILED: 'pos.drafting.fallback.providerFailed',
  OUTPUT_REJECTED: 'pos.drafting.fallback.outputRejected',
  DEADLINE_EXCEEDED: 'pos.drafting.fallback.deadlineExceeded',
};

export const STATUS_COPY: Readonly<Record<DraftingRunStatus, MessageId>> = {
  QUEUED: 'pos.drafting.status.queued',
  RUNNING: 'pos.drafting.status.running',
  SUCCEEDED: 'pos.drafting.status.succeeded',
  FAILED: 'pos.drafting.status.failed',
};

export const REVIEW_KIND_COPY: Readonly<Record<DraftingReviewItemKind, MessageId>> = {
  EMBEDDED_INSTRUCTION: 'pos.drafting.review.kind.embeddedInstruction',
  UNGROUNDED_ITEM: 'pos.drafting.review.kind.ungroundedItem',
  GROUNDING_MISMATCH: 'pos.drafting.review.kind.groundingMismatch',
  UNBOUND_ROLE: 'pos.drafting.review.kind.unboundRole',
  UNBOUND_EVIDENCE_CONTRACT: 'pos.drafting.review.kind.unboundEvidenceContract',
  UNBOUND_CONDITION: 'pos.drafting.review.kind.unboundCondition',
  MISSING_ROLE: 'pos.drafting.review.kind.missingRole',
  AMBIGUITY: 'pos.drafting.review.kind.ambiguity',
  UNMAPPED_CLAUSE: 'pos.drafting.review.kind.unmappedClause',
  CLAUSE_REMOVED: 'pos.drafting.review.kind.clauseRemoved',
  CLAUSE_CHANGED: 'pos.drafting.review.kind.clauseChanged',
  UNKNOWN_REFERENCE: 'pos.drafting.review.kind.unknownReference',
  REMAINING_DIAGNOSTIC: 'pos.drafting.review.kind.remainingDiagnostic',
  SKELETON_PLACEHOLDER: 'pos.drafting.review.kind.skeletonPlaceholder',
};

/** A run is still going and the screen keeps polling. */
export function isActive(status: DraftingRunStatus | undefined): boolean {
  return status === 'QUEUED' || status === 'RUNNING';
}

/** How often a running drafting run is re-read (the worker has no push channel). */
export const DRAFTING_POLL_MS = 2_000;
