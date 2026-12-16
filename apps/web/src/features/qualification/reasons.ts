import type { MessageId } from '../../app/i18n/messages.js';

/*
 * The worded reason for a refused qualification decision. The server sends the owner's reason as a
 * `CUSTOM:<REASON>` field error (`qualificationReasonMessageKey`); a reason the UI has no wording
 * for stays visible as its code, never as a blank line.
 */
const REASONS: Readonly<Record<string, MessageId>> = {
  COMPLIANCE_REVIEW_MISSING: 'pos.qualdecision.reason.complianceReviewMissing',
  CONDITION_CASE_MISSING: 'pos.qualdecision.reason.conditionCaseMissing',
  CONDITION_DUE_INVALID: 'pos.qualdecision.reason.conditionDueInvalid',
  CONDITION_OBLIGATION_MISSING: 'pos.qualdecision.reason.conditionObligationMissing',
  CONTAINMENT_NOT_EVIDENCED: 'pos.qualdecision.reason.containmentNotEvidenced',
  CONTEXT_REVIEW_ROUTE: 'pos.qualdecision.reason.contextReviewRoute',
  DECIDER_NOT_INDEPENDENT: 'pos.qualdecision.reason.deciderNotIndependent',
  DECISION_ALREADY_RECORDED: 'pos.qualdecision.reason.decisionAlreadyRecorded',
  DECISION_REVISION_CHANGED: 'pos.qualdecision.reason.decisionRevisionChanged',
  DISPOSITION_NOT_DECIDABLE: 'pos.qualdecision.reason.dispositionNotDecidable',
  EXECUTION_GATE_UNSATISFIED: 'pos.qualdecision.reason.executionGateUnsatisfied',
  INDEPENDENT_REVIEW_MISSING: 'pos.qualdecision.reason.independentReviewMissing',
  NON_WAIVABLE_FINDING: 'pos.qualdecision.reason.nonWaivableFinding',
  QUALITY_OWNER_UNRESOLVED: 'pos.qualdecision.reason.qualityOwnerUnresolved',
  RESTRICTED_DISPOSITION_APPROVAL_MISSING:
    'pos.qualdecision.reason.restrictedDispositionApprovalMissing',
  ROUTE_DISALLOWS_DISPOSITION: 'pos.qualdecision.reason.routeDisallowsDisposition',
  SCOPE_MISSING: 'pos.qualdecision.reason.scopeMissing',
  VALIDITY_EXCEEDS_POLICY: 'pos.qualdecision.reason.validityExceedsPolicy',
  VALIDITY_INVALID: 'pos.qualdecision.reason.validityInvalid',
};

export function qualificationReasonMessageId(reason: string): MessageId | undefined {
  return Object.hasOwn(REASONS, reason) ? REASONS[reason] : undefined;
}
