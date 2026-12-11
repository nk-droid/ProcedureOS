import type {
  ERROR_CATALOG,
  ErrorCode,
  FieldErrorCode,
  StandardFieldErrorCode,
} from '../errors.js';

/**
 * English default texts (S02 design §4.5). `Err.error.message` is the text for its `messageKey`;
 * texts are static and never carry restricted content. Localization ownership: OQ-06 (S17).
 */
export const MESSAGES_EN = {
  'pos.error.validationFailed': 'The request is invalid.',
  'pos.error.unauthenticated': 'The request could not be authenticated.',
  'pos.error.forbidden': 'You do not have permission to do this.',
  'pos.error.notFound': 'The requested resource was not found.',
  'pos.error.staleRevision': 'This item changed since you loaded it. Refresh and try again.',
  'pos.error.idempotencyKeyReused': 'This request was already submitted with different content.',
  'pos.error.preconditionFailed': 'This action is not possible right now.',
  'pos.error.featureDisabled': 'This feature is turned off for your organization.',
  'pos.error.sodViolation': 'Separation-of-duties rules do not allow you to do this.',
  'pos.error.delegationInvalid':
    'The delegation for this action is expired, revoked or out of scope.',
  'pos.error.contextIncomplete': 'Required context is not yet established.',
  'pos.error.contextStale': 'Required context is out of date. Refresh it and try again.',
  'pos.error.contextConflict': 'Required context has conflicting facts that need review.',
  'pos.error.scopeAmbiguous': 'The scope could not be resolved and needs review.',
  'pos.error.decisionSuperseded':
    'A newer decision replaced the one this action refers to. Review it and try again.',
  'pos.error.obligationUnsatisfied': 'An applicable obligation is not yet satisfied.',
  'pos.error.stepNotActionable': 'This step cannot take this action in its current state.',
  'pos.error.holdActive': 'An operational hold blocks this action.',
  'pos.error.evidenceInvalid': 'The evidence failed validation.',
  'pos.error.evidenceNotApplicable': 'The evidence does not match what this step requires.',
  'pos.error.evidenceNotAccepted': 'The evidence has not been accepted by the required method.',
  'pos.error.waiverNotPermitted': 'This control cannot be waived as requested.',
  'pos.error.dispositionNotPermitted': 'This qualification disposition is not allowed.',
  'pos.error.adapterCapabilityInsufficient': 'The connected system cannot represent this decision.',
  'pos.error.externalResultUnknown':
    'The outcome in the connected system is not known yet. It will be reconciled.',
  'pos.error.noEligibleVersion': 'No published version applies to this scope and time.',
  'pos.error.versionImmutable': 'Published versions cannot be changed.',
  'pos.error.publicationBlocked': 'Publication is blocked by open issues.',
  'pos.error.migrationPlanStale': 'The migration plan is out of date. Regenerate it.',
  'pos.error.migrationNotPermitted': 'This execution cannot be migrated.',
  'pos.error.draftStale': 'The draft is out of date. Prepare it again.',
  'pos.error.aiUnavailable': 'AI assistance is unavailable. You can continue manually.',
  'pos.error.aiOutputRejected': 'The AI output could not be used. Try again or continue manually.',
  'pos.error.sourceUnavailable': 'The source system is unavailable. Try again shortly.',
  'pos.error.sourceAccessDenied': 'You do not have access to this source.',
  'pos.error.rateLimited': 'Too many requests. Wait a moment and try again.',
  'pos.error.dependencyUnavailable':
    'A required service is temporarily unavailable. Try again shortly.',
  'pos.error.internal': 'An unexpected error occurred.',
  'pos.error.executionNotActionable':
    'This execution cannot take this action in its current state.',
  'pos.error.holdReleaseConditionsUnmet':
    'The hold cannot be released until its release conditions are met.',
  'pos.error.changeDispositionNotPermitted': 'This change disposition is not allowed.',
  'pos.error.migrationDecisionsUnresolved': 'The migration plan has open decisions.',
  'pos.error.legalHoldActive': 'A legal hold prevents this action.',
  'pos.error.integrationNotConfigured': 'The required integration is not configured.',
  'pos.error.sourceResponseTooLarge': 'The source system returned more data than allowed.',
  // Kernel-specific variants of DEPENDENCY_UNAVAILABLE (S02 design §4.5).
  'pos.error.contention': 'The system is busy. Try again shortly.',
  'pos.error.timeout': 'The request took too long. Try again.',
  // Field error defaults (S02-DR-014); submitted values are never echoed.
  'pos.validation.required': 'This field is required.',
  'pos.validation.invalidType': 'This value has the wrong type.',
  'pos.validation.invalidFormat': 'This value has the wrong format.',
  'pos.validation.tooSmall': 'This value is too small or too short.',
  'pos.validation.tooBig': 'This value is too large or too long.',
  'pos.validation.unrecognizedKey': 'This field is not recognized.',
  'pos.validation.invalidEnum': 'This value is not one of the allowed options.',
  'pos.validation.commandMismatch': 'The command name does not match the endpoint.',
  'pos.validation.payloadTooLarge': 'The request is too large.',
  'pos.validation.prototypePollution': 'This field name is not allowed.',
  'pos.validation.cursorInvalid': 'The page cursor is invalid.',
  'pos.validation.cursorExpired': 'The page cursor has expired. Start again from the first page.',
  'pos.validation.cursorMismatch': 'The page cursor belongs to a different query.',
  'pos.validation.stale': 'This value is out of date. Refresh and try again.',
  'pos.validation.unknownFlag': 'This feature flag is not recognized.',
  'pos.validation.custom': 'This value is not valid.',
  // Default remediation texts.
  'pos.remediation.refresh': 'Refresh to load the latest version, then try again.',
  'pos.remediation.wait': 'Wait a moment, then try again.',
  'pos.remediation.contactRole': 'Contact an administrator for help.',
  // Authorization denials (S03 design §6.3, S03-DR-050): one text and one CONTACT_ROLE
  // remediation per reason. Static: never a title, name, field value or person, only the
  // caller's own relationship to the item.
  'pos.authz.denied': 'You do not have permission to do this.',
  'pos.authz.deniedRemediation': 'Ask someone with the role shown, or an administrator, for help.',
  'pos.authz.noGrant': 'None of your roles allows this action.',
  'pos.authz.noGrantRemediation':
    'Ask someone with the role shown to do this, or ask an administrator for that role.',
  'pos.authz.constraintNotMet':
    'Your role allows this action only on items you own, take part in or are assigned to.',
  'pos.authz.constraintNotMetRemediation': 'Ask someone with the role shown to do this.',
  'pos.authz.notInRoleMapping':
    'This action is reserved for the people mapped to the role this item requires.',
  'pos.authz.notInRoleMappingRemediation':
    'Ask someone with the role shown to do this, or ask an administrator to add you to it.',
  'pos.authz.roleMappingUnmapped': 'The role this item requires is not set up yet.',
  'pos.authz.roleMappingUnmappedRemediation': 'Ask an administrator to set up the required role.',
  'pos.authz.principalTypeNotPermitted': 'This kind of caller cannot perform this action.',
  'pos.authz.principalTypeNotPermittedRemediation': 'Ask a person with the role shown to do this.',
  'pos.authz.agentControlledAction': 'Assistants cannot make controlled decisions for you.',
  'pos.authz.agentControlledActionRemediation':
    'Make this decision yourself, or ask someone with the role shown.',
  'pos.authz.principalInactive': 'Your account is not active in this organization.',
  'pos.authz.principalInactiveRemediation': 'Ask an administrator to restore your access.',
  'pos.authz.tenantNotActive': 'Access to ProcedureOS is not active for your organization.',
  'pos.authz.tenantNotActiveRemediation': 'Ask an administrator of your organization for help.',
  'pos.authz.continuationInvalid': 'This automated step is not backed by a valid earlier decision.',
  'pos.authz.continuationInvalidRemediation':
    'Ask someone with the role shown to make the decision again.',
  'pos.authz.delegationExpired': 'The delegation you are acting under has expired.',
  'pos.authz.delegationExpiredRemediation':
    'Ask for a new delegation, or ask someone with the role shown to do this.',
  'pos.authz.delegationRevoked': 'The delegation you are acting under was revoked.',
  'pos.authz.delegationRevokedRemediation':
    'Ask for a new delegation, or ask someone with the role shown to do this.',
  'pos.authz.delegationOutOfScope':
    'The delegation you are acting under does not cover this action.',
  'pos.authz.delegationOutOfScopeRemediation':
    'Ask for a delegation that covers this action, or ask someone with the role shown.',
  'pos.authz.delegatorLacksPermission':
    'The person who delegated this action to you can no longer do it themselves.',
  'pos.authz.delegatorLacksPermissionRemediation': 'Ask someone with the role shown to do this.',
  'pos.authz.sodRequesterSelfApproval':
    'You requested or started this work, so you cannot approve it.',
  'pos.authz.sodRequesterSelfApprovalRemediation':
    'Ask another person with the role shown to decide.',
  'pos.authz.sodPerformerSoleApprover':
    'You performed work this approval covers, so you cannot be its only approver.',
  'pos.authz.sodPerformerSoleApproverRemediation':
    'Ask another person with the role shown to approve it.',
  'pos.authz.sodAuthorSelfPublish':
    'You authored this version, so it needs an independent review first.',
  'pos.authz.sodAuthorSelfPublishRemediation':
    'Ask another person with the role shown to review it.',
  'pos.authz.sodGroupProxyWithoutGrant':
    'Your group membership does not give you the right to make this decision.',
  'pos.authz.sodGroupProxyWithoutGrantRemediation':
    'Ask a member with decision rights to decide, or ask an administrator.',
  'pos.authz.sodDistinctApprovers':
    'You already decided a related approval, and these approvals need different people.',
  'pos.authz.sodDistinctApproversRemediation': 'Ask another person with the role shown to decide.',
  'pos.authz.sodWaiverSelfDecision':
    'You requested this waiver or raised its deviation, so you cannot decide it.',
  'pos.authz.sodWaiverSelfDecisionRemediation': 'Ask another person with the role shown to decide.',
  'pos.authz.sodMigrationSelfApproval':
    'You planned this migration, so another person must approve it.',
  'pos.authz.sodMigrationSelfApprovalRemediation':
    'Ask another person with the role shown to approve it.',
  'pos.authz.sodChangeDispositionSelfReview':
    'You classified this change, so another person must record its disposition.',
  'pos.authz.sodChangeDispositionSelfReviewRemediation':
    'Ask another person with the role shown to record it.',
  'pos.authz.sodAdminSelfGrantControlled':
    'You cannot give yourself a role that makes controlled decisions.',
  'pos.authz.sodAdminSelfGrantControlledRemediation':
    'Ask another administrator to make this change.',
  'pos.authz.sodDestructiveActionSelfConfirm':
    'You requested this action, so another person must confirm it.',
  'pos.authz.sodDestructiveActionSelfConfirmRemediation':
    'Ask another person with the role shown to confirm it.',
  // Role assignments and bootstrap administration (S03-DR-028, S03-DR-029).
  'pos.iam.lastAdmin':
    'This is the last active administrator. Assign another administrator before removing this one.',
  'pos.tenant.administrationClaimed':
    'This organization already has an administrator. Ask them for the role you need.',
  'pos.tenant.claimRequiresSiteAdmin':
    'Only an Atlassian site or Jira administrator can claim administration of ProcedureOS.',
  'pos.tenant.adminCheckUnavailable':
    'Your Atlassian administrator status could not be checked. Try again shortly.',
} as const satisfies Record<(typeof ERROR_CATALOG)[ErrorCode]['messageKey'], string> &
  Record<`pos.${string}`, string>;

export type MessageKey = keyof typeof MESSAGES_EN;

export function isMessageKey(value: string): value is MessageKey {
  return Object.prototype.hasOwnProperty.call(MESSAGES_EN, value);
}

const FIELD_ERROR_MESSAGE_KEYS = {
  REQUIRED: 'pos.validation.required',
  INVALID_TYPE: 'pos.validation.invalidType',
  INVALID_FORMAT: 'pos.validation.invalidFormat',
  TOO_SMALL: 'pos.validation.tooSmall',
  TOO_BIG: 'pos.validation.tooBig',
  UNRECOGNIZED_KEY: 'pos.validation.unrecognizedKey',
  INVALID_ENUM: 'pos.validation.invalidEnum',
  COMMAND_MISMATCH: 'pos.validation.commandMismatch',
  PAYLOAD_TOO_LARGE: 'pos.validation.payloadTooLarge',
  PROTOTYPE_POLLUTION: 'pos.validation.prototypePollution',
  CURSOR_INVALID: 'pos.validation.cursorInvalid',
  CURSOR_EXPIRED: 'pos.validation.cursorExpired',
  CURSOR_MISMATCH: 'pos.validation.cursorMismatch',
  STALE: 'pos.validation.stale',
  UNKNOWN_FLAG: 'pos.validation.unknownFlag',
} as const satisfies Record<StandardFieldErrorCode, MessageKey>;

/** Default English text for a field error; `CUSTOM:` codes share a generic text. */
export function fieldErrorMessage(code: FieldErrorCode): string {
  return code.startsWith('CUSTOM:')
    ? MESSAGES_EN['pos.validation.custom']
    : MESSAGES_EN[FIELD_ERROR_MESSAGE_KEYS[code as StandardFieldErrorCode]];
}
