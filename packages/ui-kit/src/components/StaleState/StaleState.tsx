import type { Instant } from '@procedureos/contracts';
import type { UiKitMessageKey } from '../../i18n/messages.en.js';
import { useUiKitText } from '../../i18n/useUiKitText.js';
import { ActionButton } from '../internal/ActionButton.js';
import { InstantText } from '../internal/InstantText.js';
import { StatePanel, StateText } from '../internal/StatePanel.js';
import type { StateHeadingLevel } from '../internal/StatePanel.js';

export type StaleKind = 'RECORD_CHANGED' | 'CONTEXT_STALE' | 'DATA_AGE';

export type StaleStateProps = {
  /**
   * `RECORD_CHANGED`: `CONFLICT_STALE_REVISION`; `CONTEXT_STALE`: `DECISION_SUPERSEDED`;
   * `DATA_AGE`: a read model older than its tolerance.
   */
  kind: StaleKind;
  onRefresh: () => void;
  /** A refresh is in flight. */
  refreshing?: boolean;
  /** When the shown data was read. */
  asOf?: Instant;
  /** The user's unsent input is kept in the form (S17-DR-026); says so. */
  inputKept?: boolean;
  /** Announce as an alert: the state follows something the user just submitted. */
  announce?: boolean;
  headingLevel?: StateHeadingLevel;
};

const COPY: Readonly<Record<StaleKind, { title: UiKitMessageKey; body: UiKitMessageKey }>> = {
  RECORD_CHANGED: { title: 'pos.state.stale.title', body: 'pos.state.stale.recordChanged' },
  CONTEXT_STALE: {
    title: 'pos.state.stale.contextStale.title',
    body: 'pos.state.stale.contextStale',
  },
  DATA_AGE: { title: 'pos.state.stale.dataAge.title', body: 'pos.state.stale.dataAge' },
};

/**
 * The data behind a region or form changed (S17-DR-026). Offers a refresh and never resubmits:
 * the caller keeps the user's input and submits again only when the user does.
 */
export function StaleState({
  kind,
  onRefresh,
  refreshing = false,
  asOf,
  inputKept = false,
  announce = false,
  headingLevel,
}: StaleStateProps): React.JSX.Element {
  const { t, rich } = useUiKitText();
  const copy = COPY[kind];
  return (
    <StatePanel
      tone="warning"
      icon="warning"
      title={t(copy.title)}
      headingLevel={headingLevel}
      role={announce ? 'alert' : undefined}
      testId="pos-stale"
      state="STALE"
      actions={
        <ActionButton appearance="primary" busy={refreshing} onClick={onRefresh}>
          {t('pos.state.stale.refresh')}
        </ActionButton>
      }
    >
      <StateText>{t(copy.body)}</StateText>
      {inputKept ? <StateText>{t('pos.state.stale.inputKept')}</StateText> : null}
      {asOf === undefined ? null : (
        <StateText>
          {rich('pos.state.stale.asOf', { time: <InstantText key="time" instant={asOf} /> })}
        </StateText>
      )}
    </StatePanel>
  );
}
