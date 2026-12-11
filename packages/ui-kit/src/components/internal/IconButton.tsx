import type { CSSProperties } from 'react';
import { token } from '@atlaskit/tokens';
import type { IconComponent } from '../../tokens/statusIcons.js';

// Minimum 24×24 target (S17-DR-059); the browser focus ring is kept.
const buttonStyle: CSSProperties = {
  display: 'inline-flex',
  alignItems: 'center',
  justifyContent: 'center',
  minWidth: token('space.300'),
  minHeight: token('space.300'),
  padding: token('space.0'),
  borderWidth: token('border.width'),
  borderStyle: 'solid',
  borderColor: token('color.border'),
  borderRadius: token('radius.small'),
  backgroundColor: token('color.background.neutral.subtle'),
  color: token('color.icon'),
  cursor: 'pointer',
};

/** Icon-only button; `label` is its accessible name. */
export function IconButton({
  label,
  icon: Icon,
  onClick,
}: {
  label: string;
  icon: IconComponent;
  onClick: () => void;
}): React.JSX.Element {
  return (
    <button type="button" style={buttonStyle} aria-label={label} onClick={onClick}>
      <Icon label="" size="small" />
    </button>
  );
}
