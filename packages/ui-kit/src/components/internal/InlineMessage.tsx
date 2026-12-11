import type { CSSProperties, ReactNode } from 'react';
import { token } from '@atlaskit/tokens';
import { STATUS_ICONS } from '../../tokens/statusIcons.js';
import type { StatusIcon, Tone } from '../../tokens/statusTones.js';
import { TONE_COLORS } from '../../tokens/toneStyles.js';

const messageStyle: CSSProperties = {
  display: 'flex',
  alignItems: 'flex-start',
  gap: token('space.075'),
  margin: token('space.0'),
  font: token('font.body'),
  color: token('color.text'),
};

/** A line of text led by a decorative status glyph; the text carries the meaning. */
export function InlineMessage({
  tone,
  icon,
  children,
  testId,
}: {
  tone: Tone;
  icon: StatusIcon;
  children: ReactNode;
  testId?: string;
}): React.JSX.Element {
  const Icon = STATUS_ICONS[icon];
  const iconStyle: CSSProperties = {
    display: 'inline-flex',
    paddingBlockStart: token('space.025'),
    color: TONE_COLORS.subtle[tone].icon,
  };
  return (
    <p style={messageStyle} data-pos-tone={tone} data-testid={testId}>
      <span style={iconStyle}>
        <Icon label="" size="small" />
      </span>
      <span>{children}</span>
    </p>
  );
}
