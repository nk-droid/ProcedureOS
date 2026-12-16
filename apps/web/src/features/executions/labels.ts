import type { BlockReasonCode } from '@procedureos/contracts';
import type { MessageId } from '../../app/i18n/messages.js';

export const BLOCK_REASON_LABELS: Readonly<Record<BlockReasonCode, MessageId>> = {
  PREREQUISITE_INCOMPLETE: 'pos.execution.block.prerequisiteIncomplete',
  CONTEXT_INCOMPLETE: 'pos.execution.block.contextIncomplete',
  CONTEXT_STALE: 'pos.execution.block.contextStale',
  CONTEXT_CONFLICT: 'pos.execution.block.contextConflict',
  SCOPE_AMBIGUOUS: 'pos.execution.block.scopeAmbiguous',
  EVIDENCE_MISSING: 'pos.execution.block.evidenceMissing',
  EVIDENCE_NOT_ACCEPTED: 'pos.execution.block.evidenceNotAccepted',
  APPROVAL_PENDING: 'pos.execution.block.approvalPending',
  HOLD_ACTIVE: 'pos.execution.block.holdActive',
  NON_WAIVABLE_BLOCKER: 'pos.execution.block.nonWaivableBlocker',
  EXTERNAL_PENDING: 'pos.execution.block.externalPending',
  INTEGRATION_FAILED: 'pos.execution.block.integrationFailed',
  OBLIGATION_REQUIRES_REVIEW: 'pos.execution.block.obligationRequiresReview',
  MIGRATION_PENDING: 'pos.execution.block.migrationPending',
};

/** The next action a block reason names, by its kind. */
export const NEXT_ACTION_LABELS: Readonly<Record<string, MessageId>> = {
  REFRESH_CONTEXT: 'pos.execution.next.refreshContext',
  RESOLVE_SCOPE: 'pos.execution.next.resolveScope',
  SUBMIT_EVIDENCE: 'pos.execution.next.submitEvidence',
  AWAIT_ASSESSMENT: 'pos.execution.next.awaitAssessment',
  AWAIT_APPROVAL: 'pos.execution.next.awaitApproval',
  CONTACT_ROLE: 'pos.execution.next.contactRole',
  RESOLVE_OBLIGATION_REVIEW: 'pos.execution.next.resolveObligationReview',
  RETRY_ACTION: 'pos.execution.next.retryAction',
  AWAIT_EXTERNAL: 'pos.execution.next.awaitExternal',
  AWAIT_HOLD_RELEASE: 'pos.execution.next.awaitHoldRelease',
  AWAIT_MIGRATION: 'pos.execution.next.awaitMigration',
  COMPLETE_PREREQUISITE: 'pos.execution.next.completePrerequisite',
};

export const TERMINAL_STATES: readonly string[] = [
  'COMPLETED',
  'COMPLETED_WITH_EXCEPTION',
  'FAILED',
  'CANCELLED',
  'TERMINATED',
];
