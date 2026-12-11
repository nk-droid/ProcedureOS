import type { CSSProperties } from 'react';
import { token } from '@atlaskit/tokens';
import VisuallyHidden from '@atlaskit/visually-hidden';
import { STATUS_ICONS } from '../../tokens/statusIcons.js';
import type { StatusIcon, Tone } from '../../tokens/statusTones.js';
import { TONE_COLORS } from '../../tokens/toneStyles.js';
import type { Emphasis } from '../../tokens/toneStyles.js';

export type BadgeSize = 'small' | 'medium';

export type ToneBadgeProps = {
  tone: Tone;
  icon: StatusIcon;
  label: string;
  size?: BadgeSize;
  emphasis?: Emphasis;
  /** Extra text for assistive technology only (e.g. a namespace). */
  hiddenText?: string;
  testId?: string;
  dataDomain?: string;
  dataValue?: string;
};

/**
 * Lozenge-style badge: decorative icon + visible text, never color alone (S17-DR-058).
 * `data-pos-tone` lets DOM assertions (`assertNoSuccessToneWhen`) find tones without styles.
 */
export function ToneBadge({
  tone,
  icon,
  label,
  size = 'medium',
  emphasis = 'subtle',
  hiddenText,
  testId,
  dataDomain,
  dataValue,
}: ToneBadgeProps): React.JSX.Element {
  const colors = TONE_COLORS[emphasis][tone];
  const Icon = STATUS_ICONS[icon];
  const badgeStyle: CSSProperties = {
    display: 'inline-flex',
    alignItems: 'center',
    gap: token('space.050'),
    paddingInline: token('space.075'),
    paddingBlock: token('space.025'),
    borderRadius: token('radius.small'),
    backgroundColor: colors.background,
    color: colors.text,
    font: token(size === 'small' ? 'font.body.small' : 'font.body'),
    fontWeight: token('font.weight.semibold'),
    verticalAlign: 'middle',
  };
  const iconStyle: CSSProperties = { display: 'inline-flex', color: colors.icon };
  return (
    <span
      style={badgeStyle}
      data-testid={testId}
      data-pos-tone={tone}
      data-pos-domain={dataDomain}
      data-pos-value={dataValue}
    >
      <span style={iconStyle}>
        <Icon label="" size={size === 'small' ? 'small' : 'medium'} />
      </span>
      <span>{label}</span>
      {hiddenText === undefined ? null : <VisuallyHidden> {hiddenText}</VisuallyHidden>}
    </span>
  );
}
