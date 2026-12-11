import type { StatusMessageKey } from '../tokens/statusTones.js';

/**
 * English status labels, one per domain value (`pos.status.<domain>.<VALUE>`). The record type
 * makes a missing or extra value a compile error. No label is the bare word "Verified" (BND-006).
 */
export const STATUS_MESSAGES_EN: Readonly<Record<StatusMessageKey, string>> = {
  'pos.status.execution.DRAFT': 'Draft',
  'pos.status.execution.READY': 'Ready',
  'pos.status.execution.RUNNING': 'Running',
  'pos.status.execution.WAITING': 'Waiting',
  'pos.status.execution.BLOCKED': 'Blocked',
  'pos.status.execution.PAUSED': 'Paused',
  'pos.status.execution.COMPLETED': 'Completed',
  'pos.status.execution.COMPLETED_WITH_EXCEPTION': 'Completed with exception',
  'pos.status.execution.FAILED': 'Failed',
  'pos.status.execution.CANCELLED': 'Cancelled',
  'pos.status.execution.TERMINATED': 'Terminated',

  'pos.status.step.LOCKED': 'Locked',
  'pos.status.step.READY': 'Ready',
  'pos.status.step.ASSIGNED': 'Assigned',
  'pos.status.step.IN_PROGRESS': 'In progress',
  'pos.status.step.WAITING_APPROVAL': 'Waiting for approval',
  'pos.status.step.WAITING_EXTERNAL': 'Waiting for external system',
  'pos.status.step.COMPLETED': 'Completed',
  'pos.status.step.SKIPPED': 'Skipped',
  'pos.status.step.WAIVED': 'Waived',
  'pos.status.step.BLOCKED': 'Blocked',
  'pos.status.step.FAILED': 'Failed',
  'pos.status.step.CANCELLED': 'Cancelled',

  'pos.status.disposition.PENDING': 'Pending',
  'pos.status.disposition.QUALIFIED': 'Qualified',
  'pos.status.disposition.QUALIFIED_WITH_RESTRICTIONS': 'Qualified with restrictions',
  'pos.status.disposition.ON_HOLD': 'On hold',
  'pos.status.disposition.SUSPENDED': 'Suspended',
  'pos.status.disposition.EXPIRED': 'Expired',
  'pos.status.disposition.REVOKED': 'Revoked',

  'pos.status.obligation.ACTIVE': 'Active',
  'pos.status.obligation.SATISFIED': 'Satisfied',
  'pos.status.obligation.REQUIRES_REVIEW': 'Requires review',
  'pos.status.obligation.WAIVED': 'Waived',
  'pos.status.obligation.RETIRED': 'Retired',
  'pos.status.obligation.BREACHED': 'Breached',
  'pos.status.obligation.TRANSFERRED': 'Transferred',

  'pos.status.evidenceAcceptance.PENDING': 'Pending review',
  'pos.status.evidenceAcceptance.ACCEPTED': 'Accepted',
  'pos.status.evidenceAcceptance.REJECTED': 'Rejected',
  'pos.status.evidenceAcceptance.INVALIDATED': 'Invalidated',

  'pos.status.evidenceMethod.SUBMITTED_UNVERIFIED': 'Submitted, not verified',
  'pos.status.evidenceMethod.HUMAN_ATTESTED': 'Reviewer attested',
  'pos.status.evidenceMethod.SOURCE_CONFIRMED': 'Confirmed by source',
  'pos.status.evidenceMethod.NOT_VERIFIABLE_BY_CONFIGURED_METHOD':
    'Not verifiable by configured method',

  'pos.status.hold.ACTIVE': 'Active hold',
  'pos.status.hold.RELEASED': 'Released',
  'pos.status.hold.SUPERSEDED': 'Superseded',

  'pos.status.changeReview.UNASSESSED': 'Unassessed',
  'pos.status.changeReview.IN_TRIAGE': 'In triage',
  'pos.status.changeReview.CLASSIFIED': 'Classified',
  'pos.status.changeReview.DRAFT_IN_PROGRESS': 'Draft in progress',
  'pos.status.changeReview.PUBLISHED': 'Published',
  'pos.status.changeReview.CLOSED_NO_ACTION': 'Closed, no action',
  'pos.status.changeReview.CLOSED': 'Closed',

  'pos.status.impact.UNCHANGED': 'Unchanged',
  'pos.status.impact.AFFECTED': 'Affected',
  'pos.status.impact.UNABLE_TO_DETERMINE': 'Unable to determine',

  'pos.status.integrationJob.INTENT_RECORDED': 'Intent recorded',
  'pos.status.integrationJob.DISPATCHED': 'Dispatched',
  'pos.status.integrationJob.SUCCEEDED': 'Succeeded',
  'pos.status.integrationJob.FAILED_RETRYABLE': 'Failed, will retry',
  'pos.status.integrationJob.FAILED_PERMANENT': 'Failed permanently',
  'pos.status.integrationJob.UNKNOWN': 'Result unknown',
  'pos.status.integrationJob.RECONCILED': 'Reconciled',
  'pos.status.integrationJob.DEAD_LETTERED': 'Dead-lettered',

  'pos.status.coverage.COMPLETE_WITHIN_DECLARED_SCOPE': 'Complete within declared scope',
  'pos.status.coverage.PARTIAL': 'Partial',
  'pos.status.coverage.UNAVAILABLE': 'Unavailable',
  'pos.status.coverage.ACCESS_LIMITED': 'Access limited',
  'pos.status.coverage.UNSUPPORTED': 'Unsupported',
  'pos.status.coverage.UNKNOWN': 'Unknown',

  'pos.status.external.NOT_APPLICABLE': 'Not applicable',
  'pos.status.external.PENDING': 'Awaiting confirmation',
  'pos.status.external.ACKNOWLEDGED': 'Confirmed',
  'pos.status.external.FAILED': 'Failed',
  'pos.status.external.UNKNOWN': 'Result unknown',

  'pos.status.deviation.OPEN': 'Open',
  'pos.status.deviation.IN_REVIEW': 'In review',
  'pos.status.deviation.CONTAINED': 'Contained',
  'pos.status.deviation.RESOLVED': 'Resolved',
  'pos.status.deviation.CLOSED': 'Closed',
  'pos.status.deviation.REJECTED': 'Rejected',

  'pos.status.waiver.REQUESTED': 'Requested',
  'pos.status.waiver.APPROVED': 'Approved',
  'pos.status.waiver.REJECTED': 'Rejected',
  'pos.status.waiver.EXPIRED': 'Expired',
  'pos.status.waiver.REVOKED': 'Revoked',

  'pos.status.procedureLifecycle.DRAFT': 'Draft',
  'pos.status.procedureLifecycle.IN_REVIEW': 'In review',
  'pos.status.procedureLifecycle.APPROVED': 'Approved',
  'pos.status.procedureLifecycle.PUBLISHED': 'Published',
  'pos.status.procedureLifecycle.SUPERSEDED': 'Superseded',
  'pos.status.procedureLifecycle.SUSPENDED': 'Suspended',
  'pos.status.procedureLifecycle.RETIRED': 'Retired',

  'pos.status.dataOrigin.LIVE': 'Live',
  'pos.status.dataOrigin.SYNTHETIC': 'Synthetic sample data',
  'pos.status.dataOrigin.SANDBOX': 'Sandbox',
  'pos.status.dataOrigin.RETROSPECTIVE': 'Retrospective',

  'pos.status.restriction.ACTIVE': 'Active',
  'pos.status.restriction.SATISFIED': 'Satisfied',
  'pos.status.restriction.BREACHED': 'Breached',
  'pos.status.restriction.EXPIRED': 'Expired',
  'pos.status.restriction.SUPERSEDED': 'Superseded',

  'pos.status.findingDisposition.OPEN': 'Open',
  'pos.status.findingDisposition.DISPOSITIONED': 'Dispositioned',
  'pos.status.findingDisposition.CLOSED': 'Closed',

  'pos.status.findingContainment.NOT_STARTED': 'Not started',
  'pos.status.findingContainment.IN_PROGRESS': 'In progress',
  'pos.status.findingContainment.CONTAINED': 'Contained',
  'pos.status.findingContainment.FAILED': 'Failed',

  'pos.status.findingCorrectiveAction.NOT_STARTED': 'Not started',
  'pos.status.findingCorrectiveAction.IN_PROGRESS': 'In progress',
  'pos.status.findingCorrectiveAction.IMPLEMENTED': 'Implemented',

  'pos.status.findingEffectiveness.NOT_REQUIRED': 'Not required',
  'pos.status.findingEffectiveness.PENDING_VERIFICATION': 'Pending verification',
  'pos.status.findingEffectiveness.VERIFIED_EFFECTIVE': 'Verified effective',
  'pos.status.findingEffectiveness.VERIFIED_INEFFECTIVE': 'Verified ineffective',

  'pos.status.findingApplicability.APPLICABLE': 'Applicable',
  'pos.status.findingApplicability.NOT_APPLICABLE': 'Not applicable',
  'pos.status.findingApplicability.UNRESOLVED': 'Unresolved',

  'pos.status.queryMethod.TEAMWORK_GRAPH': 'Teamwork Graph',
  'pos.status.queryMethod.DIRECT_SOURCE_API': 'Direct source',
  'pos.status.queryMethod.HUMAN_PROVIDED': 'Human provided',
  'pos.status.queryMethod.OFFLINE_FIXTURE': 'Offline fixture',

  'pos.status.verificationStatus.VERIFIED_BY_AUTHORITATIVE_SOURCE':
    'Verified by authoritative source',
  'pos.status.verificationStatus.DISCOVERED_UNVERIFIED': 'Discovered, not verified',
  'pos.status.verificationStatus.HUMAN_ASSERTED': 'Asserted by a person',
  'pos.status.verificationStatus.NOT_VERIFIABLE': 'Not verifiable',

  'pos.status.provenanceClass.AUTHORITATIVE_SOURCE': 'Authoritative source',
  'pos.status.provenanceClass.USER_PROVIDED': 'Provided by a user',
  'pos.status.provenanceClass.DERIVED': 'Derived',
  'pos.status.provenanceClass.AI_SUGGESTION': 'AI suggestion',
  'pos.status.provenanceClass.UNVERIFIED_EXTERNAL': 'Unverified external',

  'pos.status.accessContext.INVOKING_USER': 'Your access',
  'pos.status.accessContext.APP_SERVICE_PRINCIPAL': 'ProcedureOS app access',
  'pos.status.accessContext.SANDBOX_USER': 'Sandbox user access',
};
