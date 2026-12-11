import type { ReactNode } from 'react';
import { useUiKitText } from '../../i18n/useUiKitText.js';
import { StatePanel, StateText } from '../internal/StatePanel.js';
import type { StateHeadingLevel } from '../internal/StatePanel.js';

export type NotAvailableStateProps = {
  headingLevel?: StateHeadingLevel;
  actions?: ReactNode;
};

/**
 * A resource that is missing or hidden from the viewer. The copy is fixed and never says which:
 * `FORBIDDEN` and `NOT_FOUND` on a resource read render exactly the same (S17-DR-025, INV-11).
 */
export function NotAvailableState({
  headingLevel,
  actions,
}: NotAvailableStateProps): React.JSX.Element {
  const { t } = useUiKitText();
  return (
    <StatePanel
      tone="neutral"
      icon="unknown"
      title={t('pos.state.notAvailable.title')}
      headingLevel={headingLevel}
      actions={actions}
      testId="pos-not-available"
      state="NOT_AVAILABLE"
    >
      <StateText>{t('pos.state.notAvailable.body')}</StateText>
    </StatePanel>
  );
}
