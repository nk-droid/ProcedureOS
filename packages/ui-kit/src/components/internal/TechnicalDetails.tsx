import type { CSSProperties, ReactNode } from 'react';
import { token } from '@atlaskit/tokens';
import { useUiKitText } from '../../i18n/useUiKitText.js';

// Quiet by design: small grey text, no link colour, so the disclosure recedes behind the content.
const detailsStyle: CSSProperties = {
  font: token('font.body.small'),
  color: token('color.text.subtle'),
};
const summaryStyle: CSSProperties = {
  width: 'fit-content',
  paddingBlock: token('space.050'),
  cursor: 'pointer',
  color: token('color.text.subtlest'),
  fontWeight: token('font.weight.medium'),
};

/**
 * IDs, codes and revisions live behind this disclosure, closed by default (S17-DR-037/039).
 * Native `<details>` keeps it keyboard operable without script. `pos-details` lets the app's
 * stylesheet add the hover and marker styles inline styles cannot express.
 */
export function TechnicalDetails({ children }: { children: ReactNode }): React.JSX.Element {
  const { t } = useUiKitText();
  return (
    <details className="pos-details" style={detailsStyle} data-testid="pos-technical-details">
      <summary style={summaryStyle}>{t('pos.state.technicalDetails')}</summary>
      {children}
    </details>
  );
}
