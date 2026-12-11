import type { CSSProperties, ReactNode } from 'react';
import { token } from '@atlaskit/tokens';
import { useUiKitText } from '../../i18n/useUiKitText.js';

const detailsStyle: CSSProperties = {
  font: token('font.body.small'),
  color: token('color.text.subtle'),
};
const summaryStyle: CSSProperties = {
  cursor: 'pointer',
  minHeight: token('space.300'),
  color: token('color.link'),
};

/**
 * IDs, codes and revisions live behind this disclosure, closed by default (S17-DR-037/039).
 * Native `<details>` keeps it keyboard operable without script.
 */
export function TechnicalDetails({ children }: { children: ReactNode }): React.JSX.Element {
  const { t } = useUiKitText();
  return (
    <details style={detailsStyle} data-testid="pos-technical-details">
      <summary style={summaryStyle}>{t('pos.state.technicalDetails')}</summary>
      {children}
    </details>
  );
}
