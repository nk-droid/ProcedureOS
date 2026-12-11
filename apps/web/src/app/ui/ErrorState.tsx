import { PosError, isPosError, mapErrorToUiState } from '../bridge/errors.js';
import type { ErrorContext, UiErrorState } from '../bridge/errors.js';
import { Msg } from '../i18n/Msg.js';
import { CorrelationId } from './CorrelationId.js';
import { StateMessage } from './states.js';
import type { StateTone } from './states.js';

/** Any thrown value as a `PosError`; non-client failures (bugs) render as an internal error. */
export function toPosError(error: unknown): PosError {
  if (isPosError(error)) return error;
  return new PosError({
    code: 'INTERNAL_ERROR',
    message: error instanceof Error ? error.message : 'Unknown error',
    retryable: false,
    cause: error,
  });
}

const TONES: Readonly<Record<UiErrorState, StateTone>> = {
  FIELD_ERRORS: 'warning',
  SESSION_EXPIRED: 'warning',
  PERMISSION_DENIED: 'neutral',
  NOT_AVAILABLE: 'neutral',
  STALE: 'warning',
  INTENT_CONFLICT: 'warning',
  BLOCKED: 'warning',
  EXPLANATION: 'neutral',
  ACCEPTED_PENDING: 'neutral',
  WAITING: 'neutral',
  PARTIAL: 'warning',
  MANUAL_PATH: 'neutral',
  ERROR: 'danger',
  OUTCOME_UNKNOWN: 'warning',
};

/**
 * Renders a failed query per the error table (design §7): the state's title, the code's (or the
 * server's more specific) message, the remediation when known, the effective correlation ID and a
 * retry action. Placeholder for ui-kit `ErrorState` (T17-006).
 */
export function QueryErrorState({
  error,
  context = { operation: 'query' },
  onRetry,
  headingLevel = 2,
}: {
  error: unknown;
  context?: ErrorContext;
  onRetry?: () => void;
  headingLevel?: 1 | 2;
}): React.JSX.Element {
  const view = mapErrorToUiState(toPosError(error), context);
  const remediationId = view.remediationId;
  return (
    <StateMessage
      headingLevel={headingLevel}
      tone={TONES[view.state]}
      titleId={view.titleId}
      bodyId={view.messageId}
      actions={
        onRetry === undefined ? undefined : (
          <button type="button" className="pos-button" onClick={onRetry}>
            <Msg id="pos.state.retry" />
          </button>
        )
      }
    >
      {remediationId === undefined ? null : (
        <p className="pos-state__body">
          <Msg id={remediationId} />
        </p>
      )}
      {view.correlationId === undefined ? null : (
        <CorrelationId correlationId={view.correlationId} />
      )}
    </StateMessage>
  );
}
