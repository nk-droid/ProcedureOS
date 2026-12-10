/**
 * Error code catalog (S00 architecture §10, ratified additions §19.2).
 * A new top-level code always needs a catalog entry here; module detail codes travel in
 * `fieldErrors[].code` / `details.code`.
 */
export const ERROR_CATALOG = {
  VALIDATION_FAILED: { http: 400, retryable: false },
  UNAUTHENTICATED: { http: 401, retryable: false },
  FORBIDDEN: { http: 403, retryable: false },
  NOT_FOUND: { http: 404, retryable: false },
  CONFLICT_STALE_REVISION: { http: 409, retryable: true },
  IDEMPOTENCY_KEY_REUSED: { http: 409, retryable: false },
  PRECONDITION_FAILED: { http: 412, retryable: false },
  SOD_VIOLATION: { http: 403, retryable: false },
  DELEGATION_INVALID: { http: 403, retryable: false },
  CONTEXT_INCOMPLETE: { http: 409, retryable: true },
  CONTEXT_STALE: { http: 409, retryable: true },
  CONTEXT_CONFLICT: { http: 409, retryable: false },
  SCOPE_AMBIGUOUS: { http: 409, retryable: false },
  DECISION_SUPERSEDED: { http: 409, retryable: true },
  OBLIGATION_UNSATISFIED: { http: 409, retryable: false },
  STEP_NOT_ACTIONABLE: { http: 409, retryable: false },
  HOLD_ACTIVE: { http: 409, retryable: false },
  EVIDENCE_INVALID: { http: 422, retryable: false },
  EVIDENCE_NOT_APPLICABLE: { http: 422, retryable: false },
  EVIDENCE_NOT_ACCEPTED: { http: 409, retryable: false },
  WAIVER_NOT_PERMITTED: { http: 409, retryable: false },
  DISPOSITION_NOT_PERMITTED: { http: 409, retryable: false },
  ADAPTER_CAPABILITY_INSUFFICIENT: { http: 409, retryable: false },
  EXTERNAL_RESULT_UNKNOWN: { http: 202, retryable: true },
  NO_ELIGIBLE_VERSION: { http: 409, retryable: false },
  VERSION_IMMUTABLE: { http: 409, retryable: false },
  PUBLICATION_BLOCKED: { http: 409, retryable: false },
  MIGRATION_PLAN_STALE: { http: 409, retryable: true },
  MIGRATION_NOT_PERMITTED: { http: 409, retryable: false },
  DRAFT_STALE: { http: 409, retryable: true },
  AI_UNAVAILABLE: { http: 503, retryable: true },
  AI_OUTPUT_REJECTED: { http: 422, retryable: true },
  SOURCE_UNAVAILABLE: { http: 502, retryable: true },
  SOURCE_ACCESS_DENIED: { http: 403, retryable: false },
  RATE_LIMITED: { http: 429, retryable: true },
  DEPENDENCY_UNAVAILABLE: { http: 503, retryable: true },
  INTERNAL_ERROR: { http: 500, retryable: true },
  EXECUTION_NOT_ACTIONABLE: { http: 409, retryable: false },
  HOLD_RELEASE_CONDITIONS_UNMET: { http: 409, retryable: false },
  CHANGE_DISPOSITION_NOT_PERMITTED: { http: 409, retryable: false },
  MIGRATION_DECISIONS_UNRESOLVED: { http: 409, retryable: false },
  LEGAL_HOLD_ACTIVE: { http: 409, retryable: false },
  INTEGRATION_NOT_CONFIGURED: { http: 409, retryable: false },
  SOURCE_RESPONSE_TOO_LARGE: { http: 502, retryable: false },
} as const satisfies Record<string, { http: number; retryable: boolean }>;

export type ErrorCode = keyof typeof ERROR_CATALOG;

export const ERROR_CODES = Object.keys(ERROR_CATALOG) as readonly ErrorCode[];

export function isErrorCode(value: string): value is ErrorCode {
  return Object.prototype.hasOwnProperty.call(ERROR_CATALOG, value);
}
