import type { CSSProperties, ReactNode } from 'react';
import { token } from '@atlaskit/tokens';
import { useUiKitText } from '../../i18n/useUiKitText.js';
import { CorrelationIdChip } from '../CorrelationIdChip/CorrelationIdChip.js';
import { ActionButton } from '../internal/ActionButton.js';
import { StatePanel, StateText } from '../internal/StatePanel.js';
import { TechnicalDetails } from '../internal/TechnicalDetails.js';
import type { StateHeadingLevel, StateTone } from '../internal/StatePanel.js';

export type ErrorStateProps = {
  /** Defaults to "Something went wrong". */
  title?: ReactNode;
  /** What happened, from the error code's (or the server's more specific) message. */
  message?: ReactNode;
  /** What to do, when the server sent a remediation. */
  remediation?: ReactNode;
  /** The effective correlation ID, copyable behind "Technical details" (S17-DR-006). */
  correlationId?: string;
  /** Further technical facts (codes, reason keys), folded with the correlation ID. */
  details?: ReactNode;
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

const detailsBodyStyle: CSSProperties = {
  display: 'flex',
  flexDirection: 'column',
  alignItems: 'flex-start',
  gap: token('space.050'),
  paddingBlockStart: token('space.050'),
};

/**
 * A failed load or action, with a retry when one can help (design §7). What happened and what to
 * do come first; the correlation ID and codes stay behind a quiet "Technical details".
 */
export function ErrorState({
  title,
  message,
  remediation,
  correlationId,
  details,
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
      footer={
        correlationId === undefined && details === undefined ? undefined : (
          <TechnicalDetails>
            <div style={detailsBodyStyle}>
              {details}
              {correlationId === undefined ? null : (
                <CorrelationIdChip correlationId={correlationId} />
              )}
            </div>
          </TechnicalDetails>
        )
      }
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
    </StatePanel>
  );
}
