import type { DataOrigin } from '@procedureos/contracts';
import { useUiKitText } from '../../i18n/useUiKitText.js';
import { resolveStatus } from '../../tokens/statusTones.js';
import { ToneBadge } from '../internal/ToneBadge.js';
import type { BadgeSize } from '../internal/ToneBadge.js';

export type DataOriginLabelProps = {
  origin: DataOrigin;
  /** Demo namespace; part of the accessible name. */
  namespace?: string;
  /** `nonLiveOnly` (default) renders nothing for `LIVE` records (S17-DR-028). */
  mode?: 'always' | 'nonLiveOnly';
  size?: BadgeSize;
};

/** Labels synthetic, sandbox and retrospective records (D-25, INV-13, S17-DR-028). */
export function DataOriginLabel({
  origin,
  namespace,
  mode = 'nonLiveOnly',
  size = 'small',
}: DataOriginLabelProps): React.JSX.Element | null {
  const { t } = useUiKitText();
  if (mode === 'nonLiveOnly' && origin === 'LIVE') return null;
  const status = resolveStatus('dataOrigin', origin);
  const label = status.known
    ? t(status.messageKey)
    : t('pos.status.unrecognized', { value: origin });
  return (
    <ToneBadge
      tone={status.tone}
      icon={status.icon}
      label={label}
      size={size}
      testId="pos-data-origin"
      dataDomain="dataOrigin"
      dataValue={origin}
      {...(namespace === undefined
        ? {}
        : { hiddenText: t('pos.shell.dataOrigin.namespace', { namespace }) })}
    />
  );
}
