import type { Instant } from '@procedureos/contracts';
import { formatInstant } from '../../i18n/formatInstant.js';
import type { InstantVariant } from '../../i18n/formatInstant.js';
import { useUiKitText } from '../../i18n/useUiKitText.js';

/** `<time dateTime="‹UTC ISO›">` with localized text (S17-DR-063). */
export function InstantText({
  instant,
  variant = 'datetime',
}: {
  instant: Instant;
  variant?: InstantVariant;
}): React.JSX.Element {
  const { intl } = useUiKitText();
  return <time dateTime={instant}>{formatInstant(intl, instant, variant)}</time>;
}
