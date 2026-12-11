import { useUiKitText } from '../../i18n/useUiKitText.js';
import { resolveStatus } from '../../tokens/statusTones.js';
import type { StatusDomain } from '../../tokens/statusTones.js';
import type { Emphasis } from '../../tokens/toneStyles.js';
import { ToneBadge } from '../internal/ToneBadge.js';
import type { BadgeSize } from '../internal/ToneBadge.js';

export type StatusBadgeProps = {
  domain: StatusDomain;
  /** A domain value; anything unrecognized renders a neutral "Unrecognized status" (E-21). */
  value: string;
  size?: BadgeSize;
  emphasis?: Emphasis;
};

/** Status as icon + visible text with its tone from `statusTones.ts` (S17-DR-058). */
export function StatusBadge({
  domain,
  value,
  size = 'medium',
  emphasis = 'subtle',
}: StatusBadgeProps): React.JSX.Element {
  const { t } = useUiKitText();
  const status = resolveStatus(domain, value);
  const label = status.known ? t(status.messageKey) : t('pos.status.unrecognized', { value });
  return (
    <ToneBadge
      tone={status.tone}
      icon={status.icon}
      label={label}
      size={size}
      emphasis={emphasis}
      testId="pos-status-badge"
      dataDomain={domain}
      dataValue={value}
    />
  );
}
