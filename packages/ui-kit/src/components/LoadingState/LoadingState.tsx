import type { CSSProperties, ReactNode } from 'react';
import { token } from '@atlaskit/tokens';
import VisuallyHidden from '@atlaskit/visually-hidden';
import { useUiKitText } from '../../i18n/useUiKitText.js';

export type LoadingStateProps = {
  /** Text for assistive technology; defaults to "Loading…". */
  label?: ReactNode;
  /** Skeleton rows, 1–8 (default 3). */
  rows?: number;
};

const wrapperStyle: CSSProperties = {
  display: 'flex',
  flexDirection: 'column',
  gap: token('space.100'),
  maxWidth: '40rem',
  marginBlock: token('space.200'),
};

function rowStyle(index: number): CSSProperties {
  return {
    height: token('space.200'),
    width: index % 3 === 2 ? '60%' : '100%',
    borderRadius: token('radius.small'),
    backgroundColor: token('color.skeleton'),
  };
}

/**
 * A busy region (design §2.4): `aria-busy` with a text alternative; the skeleton rows are
 * decorative. `DataBoundary` shows it only after 150 ms (S17-DR-023).
 */
export function LoadingState({ label, rows = 3 }: LoadingStateProps): React.JSX.Element {
  const { t } = useUiKitText();
  const count = Math.min(Math.max(Math.trunc(rows), 1), 8);
  return (
    <div role="status" aria-busy="true" style={wrapperStyle} data-testid="pos-loading">
      <VisuallyHidden>{label ?? t('pos.state.loading')}</VisuallyHidden>
      {Array.from({ length: count }, (_, index) => (
        <div key={index} aria-hidden="true" style={rowStyle(index)} />
      ))}
    </div>
  );
}
