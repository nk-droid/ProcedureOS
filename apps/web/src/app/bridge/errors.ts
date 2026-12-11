import { ERROR_CATALOG } from '@procedureos/contracts';
import type { ErrorCode, FieldError, Remediation } from '@procedureos/contracts';
import { isMessageId } from '../i18n/messages.js';
import type { MessageId } from '../i18n/messages.js';

/**
 * The UI error model (design §4.2, §7): every server `ErrorCode` (S00 §10) and every client-side
 * failure maps to one UI state. `ERROR_UI_RULES` must name every code, so a new catalog code
 * without a mapping fails typecheck (S17-AC-004).
 */

/** Failures the client detects itself. `BAD_RESPONSE`: a body that is not a response envelope. */
export const CLIENT_ERROR_CODES = [
  'NETWORK',
  'TIMEOUT',
  'CLIENT_VALIDATION',
  'BAD_RESPONSE',
] as const;
export type ClientErrorCode = (typeof CLIENT_ERROR_CODES)[number];
export type PosErrorCode = ErrorCode | ClientErrorCode;

export type PosErrorInit = {
  readonly code: PosErrorCode;
  readonly message: string;
  readonly retryable: boolean;
  /** Effective ID from the error envelope, else the client-proposed one. */
  readonly correlationId?: string;
  readonly messageKey?: string;
  readonly fieldErrors?: readonly FieldError[];
  readonly remediation?: Remediation;
  readonly retryAfterMs?: number;
  readonly httpStatus?: number;
  readonly cause?: unknown;
};

/** Every failed control-plane call surfaces as a `PosError`. */
export class PosError extends Error {
  readonly code: PosErrorCode;
  readonly retryable: boolean;
  readonly correlationId: string | undefined;
  readonly messageKey: string | undefined;
  readonly fieldErrors: readonly FieldError[];
  readonly remediation: Remediation | undefined;
  readonly retryAfterMs: number | undefined;
  readonly httpStatus: number | undefined;

  constructor(init: PosErrorInit) {
    super(init.message, init.cause === undefined ? undefined : { cause: init.cause });
    this.name = 'PosError';
    this.code = init.code;
    this.retryable = init.retryable;
    this.correlationId = init.correlationId;
    this.messageKey = init.messageKey;
    this.fieldErrors = init.fieldErrors ?? [];
    this.remediation = init.remediation;
    this.retryAfterMs = init.retryAfterMs;
    this.httpStatus = init.httpStatus;
  }
}

export function isPosError(value: unknown): value is PosError {
  return value instanceof PosError;
}

/** Region and command states an error renders as (design §5.1, §7). */
export type UiErrorState =
  /** Field errors inline plus a summary. */
  | 'FIELD_ERRORS'
  /** "Session expired — reload". */
  | 'SESSION_EXPIRED'
  /** Area or list: `PermissionDeniedState` with the required role. */
  | 'PERMISSION_DENIED'
  /** Resource missing or hidden: identical copy for both (INV-11, S17-DR-025). */
  | 'NOT_AVAILABLE'
  /** Record or decision context changed: refresh, keep local input. */
  | 'STALE'
  /** Same idempotency key, different content: a new intent is required. */
  | 'INTENT_CONFLICT'
  /** A blocker or hold with remediation (`BlockerCard`, `HoldBanner`). */
  | 'BLOCKED'
  /** A rule refused the action; explain it and name who can act. */
  | 'EXPLANATION'
  /** Accepted, external outcome unknown: poll the owner view. */
  | 'ACCEPTED_PENDING'
  /** Rate limited: wait for `retryAfter`. */
  | 'WAITING'
  /** One region failed; the rest of the screen renders. */
  | 'PARTIAL'
  /** AI unavailable: the manual path stays open. */
  | 'MANUAL_PATH'
  /** `ErrorState` with retry and correlation ID. */
  | 'ERROR'
  /** A command whose outcome is unknown: re-query, never resubmit with a new key. */
  | 'OUTCOME_UNKNOWN';

export type ErrorUiRule = {
  /** State for reads (and commands unless `commandState` is set). */
  readonly state: UiErrorState;
  /** State when a command fails with this code. */
  readonly commandState?: UiErrorState;
  /** Auto retry per §7 / S17-DR-008: only queries, only when the error is `retryable`. */
  readonly autoRetry: 'QUERIES' | 'NEVER';
  /** S17-DR-020: capabilities are refetched after this code. */
  readonly refetchCapabilities?: true;
};

export type ErrorUiRuleTable = Readonly<Record<PosErrorCode, ErrorUiRule>>;

const never: ErrorUiRule['autoRetry'] = 'NEVER';
const queries: ErrorUiRule['autoRetry'] = 'QUERIES';

export const ERROR_UI_RULES = {
  VALIDATION_FAILED: { state: 'FIELD_ERRORS', autoRetry: never },
  UNAUTHENTICATED: { state: 'SESSION_EXPIRED', autoRetry: never },
  FORBIDDEN: { state: 'PERMISSION_DENIED', autoRetry: never, refetchCapabilities: true },
  NOT_FOUND: { state: 'NOT_AVAILABLE', autoRetry: never },
  CONFLICT_STALE_REVISION: { state: 'STALE', autoRetry: never },
  IDEMPOTENCY_KEY_REUSED: { state: 'INTENT_CONFLICT', autoRetry: never },
  PRECONDITION_FAILED: { state: 'BLOCKED', autoRetry: never },
  SOD_VIOLATION: { state: 'EXPLANATION', autoRetry: never, refetchCapabilities: true },
  DELEGATION_INVALID: { state: 'EXPLANATION', autoRetry: never, refetchCapabilities: true },
  CONTEXT_INCOMPLETE: { state: 'BLOCKED', autoRetry: never },
  CONTEXT_STALE: { state: 'BLOCKED', autoRetry: never },
  CONTEXT_CONFLICT: { state: 'BLOCKED', autoRetry: never },
  SCOPE_AMBIGUOUS: { state: 'BLOCKED', autoRetry: never },
  DECISION_SUPERSEDED: { state: 'STALE', autoRetry: never },
  OBLIGATION_UNSATISFIED: { state: 'BLOCKED', autoRetry: never },
  STEP_NOT_ACTIONABLE: { state: 'BLOCKED', autoRetry: never },
  HOLD_ACTIVE: { state: 'BLOCKED', autoRetry: never },
  EVIDENCE_INVALID: { state: 'EXPLANATION', autoRetry: never },
  EVIDENCE_NOT_APPLICABLE: { state: 'EXPLANATION', autoRetry: never },
  EVIDENCE_NOT_ACCEPTED: { state: 'EXPLANATION', autoRetry: never },
  WAIVER_NOT_PERMITTED: { state: 'EXPLANATION', autoRetry: never },
  DISPOSITION_NOT_PERMITTED: { state: 'EXPLANATION', autoRetry: never },
  ADAPTER_CAPABILITY_INSUFFICIENT: { state: 'EXPLANATION', autoRetry: never },
  EXTERNAL_RESULT_UNKNOWN: { state: 'ACCEPTED_PENDING', autoRetry: never },
  NO_ELIGIBLE_VERSION: { state: 'EXPLANATION', autoRetry: never },
  VERSION_IMMUTABLE: { state: 'EXPLANATION', autoRetry: never },
  PUBLICATION_BLOCKED: { state: 'EXPLANATION', autoRetry: never },
  MIGRATION_PLAN_STALE: { state: 'STALE', autoRetry: never },
  MIGRATION_NOT_PERMITTED: { state: 'EXPLANATION', autoRetry: never },
  DRAFT_STALE: { state: 'STALE', autoRetry: never },
  AI_UNAVAILABLE: { state: 'MANUAL_PATH', autoRetry: queries },
  AI_OUTPUT_REJECTED: { state: 'MANUAL_PATH', autoRetry: queries },
  SOURCE_UNAVAILABLE: { state: 'PARTIAL', autoRetry: queries },
  SOURCE_ACCESS_DENIED: { state: 'PARTIAL', autoRetry: never },
  RATE_LIMITED: { state: 'WAITING', autoRetry: queries },
  DEPENDENCY_UNAVAILABLE: { state: 'ERROR', autoRetry: queries },
  INTERNAL_ERROR: { state: 'ERROR', autoRetry: queries },
  EXECUTION_NOT_ACTIONABLE: { state: 'BLOCKED', autoRetry: never },
  HOLD_RELEASE_CONDITIONS_UNMET: { state: 'BLOCKED', autoRetry: never },
  CHANGE_DISPOSITION_NOT_PERMITTED: { state: 'EXPLANATION', autoRetry: never },
  MIGRATION_DECISIONS_UNRESOLVED: { state: 'BLOCKED', autoRetry: never },
  LEGAL_HOLD_ACTIVE: { state: 'BLOCKED', autoRetry: never },
  INTEGRATION_NOT_CONFIGURED: { state: 'EXPLANATION', autoRetry: never },
  SOURCE_RESPONSE_TOO_LARGE: { state: 'PARTIAL', autoRetry: never },
  NETWORK: { state: 'ERROR', commandState: 'OUTCOME_UNKNOWN', autoRetry: queries },
  TIMEOUT: { state: 'ERROR', commandState: 'OUTCOME_UNKNOWN', autoRetry: never },
  CLIENT_VALIDATION: { state: 'ERROR', autoRetry: never },
  BAD_RESPONSE: { state: 'ERROR', commandState: 'OUTCOME_UNKNOWN', autoRetry: queries },
} as const satisfies ErrorUiRuleTable;

/** Message IDs of the client-side codes (server codes use the S00 §10 catalog keys). */
const CLIENT_MESSAGE_IDS = {
  NETWORK: 'pos.error.network',
  TIMEOUT: 'pos.error.clientTimeout',
  CLIENT_VALIDATION: 'pos.error.clientValidation',
  BAD_RESPONSE: 'pos.error.badResponse',
} as const satisfies Record<ClientErrorCode, MessageId>;

const isClientCode = (code: PosErrorCode): code is ClientErrorCode =>
  (CLIENT_ERROR_CODES as readonly string[]).includes(code);

/** The catalog message ID for a code: `pos.error.<code>` (S02 catalog) or a client key. */
export function codeMessageId(code: PosErrorCode): MessageId {
  if (isClientCode(code)) return CLIENT_MESSAGE_IDS[code];
  const key = ERROR_CATALOG[code].messageKey;
  // Completeness is tested: every catalog key has a UI message.
  return isMessageId(key) ? key : 'pos.error.internal';
}

const STATE_TITLE_IDS = {
  FIELD_ERRORS: 'pos.state.fieldErrors.title',
  SESSION_EXPIRED: 'pos.state.sessionExpired.title',
  PERMISSION_DENIED: 'pos.state.permissionDenied.title',
  NOT_AVAILABLE: 'pos.state.notAvailable.title',
  STALE: 'pos.state.stale.title',
  INTENT_CONFLICT: 'pos.state.intentConflict.title',
  BLOCKED: 'pos.state.blocked.title',
  EXPLANATION: 'pos.state.explanation.title',
  ACCEPTED_PENDING: 'pos.state.acceptedPending.title',
  WAITING: 'pos.state.waiting.title',
  PARTIAL: 'pos.state.partial.title',
  MANUAL_PATH: 'pos.state.manualPath.title',
  ERROR: 'pos.state.error.title',
  OUTCOME_UNKNOWN: 'pos.state.outcomeUnknown.title',
} as const satisfies Record<UiErrorState, MessageId>;

export type UiErrorView = {
  readonly state: UiErrorState;
  readonly titleId: MessageId;
  /** What happened: the server's more specific key when the UI knows it, else the code's key. */
  readonly messageId: MessageId;
  /** What to do, when the server sent a remediation the UI can render. */
  readonly remediationId?: MessageId;
  readonly correlationId?: string;
  readonly refetchCapabilities: boolean;
};

export type ErrorContext = {
  readonly operation: 'query' | 'command';
  /** Reads of a single resource render FORBIDDEN exactly like NOT_FOUND (INV-11). */
  readonly target?: 'area' | 'resource';
};

/** Maps a failure to its UI state and message keys (design §5.7.1). */
export function mapErrorToUiState(error: PosError, context: ErrorContext): UiErrorView {
  const rule: ErrorUiRule = ERROR_UI_RULES[error.code];
  let state: UiErrorState = rule.state;
  if (context.operation === 'command' && rule.commandState !== undefined) state = rule.commandState;
  if (error.code === 'FORBIDDEN' && context.target === 'resource') state = 'NOT_AVAILABLE';
  const messageId =
    state === 'NOT_AVAILABLE'
      ? 'pos.error.notFound'
      : error.messageKey !== undefined && isMessageId(error.messageKey)
        ? error.messageKey
        : codeMessageId(error.code);
  const remediationKey = error.remediation?.messageKey;
  return {
    state,
    titleId: STATE_TITLE_IDS[state],
    messageId,
    ...(remediationKey !== undefined && isMessageId(remediationKey)
      ? { remediationId: remediationKey }
      : {}),
    ...(error.correlationId === undefined ? {} : { correlationId: error.correlationId }),
    refetchCapabilities: rule.refetchCapabilities === true,
  };
}

/** Rate limits longer than this render a waiting state instead of retrying (T17-002 edge case). */
export const MAX_AUTO_RETRY_AFTER_MS = 30_000;
export const MAX_QUERY_RETRIES = 2;

/** S17-DR-008: queries retry at most twice, only for retryable errors with an auto-retry rule. */
export function shouldRetryQuery(failureCount: number, error: unknown): boolean {
  if (!isPosError(error) || failureCount >= MAX_QUERY_RETRIES) return false;
  if (!error.retryable || ERROR_UI_RULES[error.code].autoRetry !== 'QUERIES') return false;
  return error.retryAfterMs === undefined || error.retryAfterMs <= MAX_AUTO_RETRY_AFTER_MS;
}

/** `500 ms × 3^n` with ±20 % jitter, or the server's `retryAfter` (S17-DR-008). */
export function queryRetryDelay(
  attempt: number,
  error: unknown,
  random: () => number = Math.random,
): number {
  if (isPosError(error) && error.retryAfterMs !== undefined) return error.retryAfterMs;
  const base = 500 * 3 ** attempt;
  return Math.round(base * (0.8 + 0.4 * random()));
}
