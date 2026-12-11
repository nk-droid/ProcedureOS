import type { CSSProperties, ReactNode } from 'react';
import { token } from '@atlaskit/tokens';

export type ActionAppearance = 'default' | 'primary';

// Minimum 24×24 target (S17-DR-059); the browser focus ring is kept.
function buttonStyle(appearance: ActionAppearance, disabled: boolean): CSSProperties {
  const primary = appearance === 'primary';
  return {
    minWidth: token('space.300'),
    minHeight: token('space.400'),
    paddingInline: token('space.150'),
    borderWidth: token('border.width'),
    borderStyle: 'solid',
    borderColor: primary ? token('color.border.brand') : token('color.border'),
    borderRadius: token('radius.small'),
    backgroundColor: disabled
      ? token('color.background.disabled')
      : primary
        ? token('color.background.brand.bold')
        : token('color.background.neutral'),
    color: disabled
      ? token('color.text.disabled')
      : primary
        ? token('color.text.inverse')
        : token('color.text'),
    font: token('font.body'),
    fontWeight: token('font.weight.medium'),
    cursor: disabled ? 'not-allowed' : 'pointer',
  };
}

/** A text button for state actions (retry, refresh). */
export function ActionButton({
  onClick,
  children,
  appearance = 'default',
  disabled = false,
  busy = false,
}: {
  onClick: () => void;
  children: ReactNode;
  appearance?: ActionAppearance;
  disabled?: boolean;
  /** Work started by this button is in flight; the button stays focusable but inert. */
  busy?: boolean;
}): React.JSX.Element {
  const inert = disabled || busy;
  return (
    <button
      type="button"
      style={buttonStyle(appearance, inert)}
      aria-disabled={inert ? true : undefined}
      aria-busy={busy ? true : undefined}
      onClick={() => {
        if (!inert) onClick();
      }}
    >
      {children}
    </button>
  );
}
