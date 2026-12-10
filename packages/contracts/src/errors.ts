/**
 * Error code catalog (S00 architecture §10, ratified additions §19.2; S02-DR-031). The single
 * source of `code → { httpStatus, retryable, messageKey, remediation }`. A new top-level code always
 * needs a catalog entry here; module detail codes travel in `fieldErrors[].code` / `details.code`.
 */

export const REMEDIATION_KINDS = ['ACTION', 'CONTACT_ROLE', 'REFRESH', 'WAIT'] as const;
export type RemediationKind = (typeof REMEDIATION_KINDS)[number];

export type ErrorCatalogEntry = {
  readonly httpStatus: number;
  /** S00 qualifiers such as "yes (after refresh)" are `true`; the remediation says how. */
  readonly retryable: boolean;
  /** FormatJS key; English defaults live in `messages/en.ts`. */
  readonly messageKey: `pos.error.${string}`;
  /** Default remediation; handlers may supply a more specific one. */
  readonly remediation?: RemediationKind;
};

export const ERROR_CATALOG = {
  VALIDATION_FAILED: {
    httpStatus: 400,
    retryable: false,
    messageKey: 'pos.error.validationFailed',
  },
  UNAUTHENTICATED: { httpStatus: 401, retryable: false, messageKey: 'pos.error.unauthenticated' },
  FORBIDDEN: { httpStatus: 403, retryable: false, messageKey: 'pos.error.forbidden' },
  NOT_FOUND: { httpStatus: 404, retryable: false, messageKey: 'pos.error.notFound' },
  CONFLICT_STALE_REVISION: {
    httpStatus: 409,
    retryable: true,
    messageKey: 'pos.error.staleRevision',
    remediation: 'REFRESH',
  },
  IDEMPOTENCY_KEY_REUSED: {
    httpStatus: 409,
    retryable: false,
    messageKey: 'pos.error.idempotencyKeyReused',
  },
  PRECONDITION_FAILED: {
    httpStatus: 412,
    retryable: false,
    messageKey: 'pos.error.preconditionFailed',
  },
  SOD_VIOLATION: { httpStatus: 403, retryable: false, messageKey: 'pos.error.sodViolation' },
  DELEGATION_INVALID: {
    httpStatus: 403,
    retryable: false,
    messageKey: 'pos.error.delegationInvalid',
  },
  CONTEXT_INCOMPLETE: {
    httpStatus: 409,
    retryable: true,
    messageKey: 'pos.error.contextIncomplete',
  },
  CONTEXT_STALE: {
    httpStatus: 409,
    retryable: true,
    messageKey: 'pos.error.contextStale',
    remediation: 'REFRESH',
  },
  CONTEXT_CONFLICT: { httpStatus: 409, retryable: false, messageKey: 'pos.error.contextConflict' },
  SCOPE_AMBIGUOUS: { httpStatus: 409, retryable: false, messageKey: 'pos.error.scopeAmbiguous' },
  DECISION_SUPERSEDED: {
    httpStatus: 409,
    retryable: true,
    messageKey: 'pos.error.decisionSuperseded',
  },
  OBLIGATION_UNSATISFIED: {
    httpStatus: 409,
    retryable: false,
    messageKey: 'pos.error.obligationUnsatisfied',
  },
  STEP_NOT_ACTIONABLE: {
    httpStatus: 409,
    retryable: false,
    messageKey: 'pos.error.stepNotActionable',
  },
  HOLD_ACTIVE: { httpStatus: 409, retryable: false, messageKey: 'pos.error.holdActive' },
  EVIDENCE_INVALID: { httpStatus: 422, retryable: false, messageKey: 'pos.error.evidenceInvalid' },
  EVIDENCE_NOT_APPLICABLE: {
    httpStatus: 422,
    retryable: false,
    messageKey: 'pos.error.evidenceNotApplicable',
  },
  EVIDENCE_NOT_ACCEPTED: {
    httpStatus: 409,
    retryable: false,
    messageKey: 'pos.error.evidenceNotAccepted',
  },
  WAIVER_NOT_PERMITTED: {
    httpStatus: 409,
    retryable: false,
    messageKey: 'pos.error.waiverNotPermitted',
  },
  DISPOSITION_NOT_PERMITTED: {
    httpStatus: 409,
    retryable: false,
    messageKey: 'pos.error.dispositionNotPermitted',
  },
  ADAPTER_CAPABILITY_INSUFFICIENT: {
    httpStatus: 409,
    retryable: false,
    messageKey: 'pos.error.adapterCapabilityInsufficient',
  },
  EXTERNAL_RESULT_UNKNOWN: {
    httpStatus: 202,
    retryable: true,
    messageKey: 'pos.error.externalResultUnknown',
  },
  NO_ELIGIBLE_VERSION: {
    httpStatus: 409,
    retryable: false,
    messageKey: 'pos.error.noEligibleVersion',
  },
  VERSION_IMMUTABLE: {
    httpStatus: 409,
    retryable: false,
    messageKey: 'pos.error.versionImmutable',
  },
  PUBLICATION_BLOCKED: {
    httpStatus: 409,
    retryable: false,
    messageKey: 'pos.error.publicationBlocked',
  },
  MIGRATION_PLAN_STALE: {
    httpStatus: 409,
    retryable: true,
    messageKey: 'pos.error.migrationPlanStale',
  },
  MIGRATION_NOT_PERMITTED: {
    httpStatus: 409,
    retryable: false,
    messageKey: 'pos.error.migrationNotPermitted',
  },
  DRAFT_STALE: { httpStatus: 409, retryable: true, messageKey: 'pos.error.draftStale' },
  AI_UNAVAILABLE: { httpStatus: 503, retryable: true, messageKey: 'pos.error.aiUnavailable' },
  AI_OUTPUT_REJECTED: {
    httpStatus: 422,
    retryable: true,
    messageKey: 'pos.error.aiOutputRejected',
  },
  SOURCE_UNAVAILABLE: {
    httpStatus: 502,
    retryable: true,
    messageKey: 'pos.error.sourceUnavailable',
  },
  SOURCE_ACCESS_DENIED: {
    httpStatus: 403,
    retryable: false,
    messageKey: 'pos.error.sourceAccessDenied',
  },
  RATE_LIMITED: {
    httpStatus: 429,
    retryable: true,
    messageKey: 'pos.error.rateLimited',
    remediation: 'WAIT',
  },
  DEPENDENCY_UNAVAILABLE: {
    httpStatus: 503,
    retryable: true,
    messageKey: 'pos.error.dependencyUnavailable',
    remediation: 'WAIT',
  },
  INTERNAL_ERROR: { httpStatus: 500, retryable: true, messageKey: 'pos.error.internal' },
  EXECUTION_NOT_ACTIONABLE: {
    httpStatus: 409,
    retryable: false,
    messageKey: 'pos.error.executionNotActionable',
  },
  HOLD_RELEASE_CONDITIONS_UNMET: {
    httpStatus: 409,
    retryable: false,
    messageKey: 'pos.error.holdReleaseConditionsUnmet',
  },
  CHANGE_DISPOSITION_NOT_PERMITTED: {
    httpStatus: 409,
    retryable: false,
    messageKey: 'pos.error.changeDispositionNotPermitted',
  },
  MIGRATION_DECISIONS_UNRESOLVED: {
    httpStatus: 409,
    retryable: false,
    messageKey: 'pos.error.migrationDecisionsUnresolved',
  },
  LEGAL_HOLD_ACTIVE: { httpStatus: 409, retryable: false, messageKey: 'pos.error.legalHoldActive' },
  INTEGRATION_NOT_CONFIGURED: {
    httpStatus: 409,
    retryable: false,
    messageKey: 'pos.error.integrationNotConfigured',
  },
  SOURCE_RESPONSE_TOO_LARGE: {
    httpStatus: 502,
    retryable: false,
    messageKey: 'pos.error.sourceResponseTooLarge',
  },
} as const satisfies Record<string, ErrorCatalogEntry>;

export type ErrorCode = keyof typeof ERROR_CATALOG;

export const ERROR_CODES = Object.keys(ERROR_CATALOG) as readonly ErrorCode[];

export function isErrorCode(value: string): value is ErrorCode {
  return Object.prototype.hasOwnProperty.call(ERROR_CATALOG, value);
}

/** `fieldErrors[].code` values (S02-DR-014). Module detail codes use `CUSTOM:<UPPER_SNAKE>`. */
export const FIELD_ERROR_CODES = [
  'REQUIRED',
  'INVALID_TYPE',
  'INVALID_FORMAT',
  'TOO_SMALL',
  'TOO_BIG',
  'UNRECOGNIZED_KEY',
  'INVALID_ENUM',
  'COMMAND_MISMATCH',
  'PAYLOAD_TOO_LARGE',
  'PROTOTYPE_POLLUTION',
  'CURSOR_INVALID',
  'CURSOR_EXPIRED',
  'CURSOR_MISMATCH',
  'STALE',
  'UNKNOWN_FLAG',
] as const;
export type StandardFieldErrorCode = (typeof FIELD_ERROR_CODES)[number];
export type FieldErrorCode = StandardFieldErrorCode | `CUSTOM:${string}`;

export const CUSTOM_FIELD_ERROR_CODE_PATTERN = /^CUSTOM:[A-Z][A-Z0-9]*(?:_[A-Z0-9]+)*$/;

/** `VALIDATION_FAILED` carries at most this many field errors (S02-DR-014). */
export const MAX_FIELD_ERRORS = 50;

export function isFieldErrorCode(value: string): value is FieldErrorCode {
  return (
    (FIELD_ERROR_CODES as readonly string[]).includes(value) ||
    CUSTOM_FIELD_ERROR_CODE_PATTERN.test(value)
  );
}
