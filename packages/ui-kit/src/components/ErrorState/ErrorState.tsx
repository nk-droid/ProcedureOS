import type { ReactNode } from 'react';
import { useUiKitText } from '../../i18n/useUiKitText.js';
import { CorrelationIdChip } from '../CorrelationIdChip/CorrelationIdChip.js';
import { ActionButton } from '../internal/ActionButton.js';
import { StatePanel, StateText } from '../internal/StatePanel.js';
import type { StateHeadingLevel, StateTone } from '../internal/StatePanel.js';

export type ErrorStateProps = {
  /** Defaults to "Something went wrong". */
  title?: ReactNode;
  /** What happened, from the error code's (or the server's more specific) message. */
  message?: ReactNode;
  /** What to do, when the server sent a remediation. */
  remediation?: ReactNode;
  /** The effective correlation ID, shown and copyable (S17-DR-006). */
  correlationId?: string;
  onRetry?: () => void;
  /** A retry is in flight. */
  retrying?: boolean;
  /** Other actions after the retry. */
  actions?: ReactNode;
  tone?: Extract<StateTone, 'warning' | 'danger'>;
  /** Announce as an alert: only for failures of something the user just did (design §2.4). */
  announce?: boolean;
  headingLevel?: StateHeadingLevel;
};

/** A failed load or action, with the correlation ID and a retry when one can help (design §7). */
export function ErrorState({
  title,
  message,
  remediation,
  correlationId,
  onRetry,
  retrying = false,
  actions,
  tone = 'danger',
  announce = false,
  headingLevel,
}: ErrorStateProps): React.JSX.Element {
  const { t } = useUiKitText();
  const retry =
    onRetry === undefined ? null : (
      <ActionButton busy={retrying} onClick={onRetry}>
        {t('pos.state.retry')}
      </ActionButton>
    );
  return (
    <StatePanel
      tone={tone}
      icon="error"
      title={title ?? t('pos.state.error.title')}
      headingLevel={headingLevel}
      role={announce ? 'alert' : undefined}
      testId="pos-error-state"
      state="ERROR"
      actions={
        retry === null && actions === undefined ? undefined : (
          <>
            {retry}
            {actions}
          </>
        )
      }
    >
      {message === undefined ? null : <StateText>{message}</StateText>}
      {remediation === undefined ? null : <StateText>{remediation}</StateText>}
      {correlationId === undefined ? null : <CorrelationIdChip correlationId={correlationId} />}
    </StatePanel>
  );
}
