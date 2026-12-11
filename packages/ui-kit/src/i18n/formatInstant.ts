import type { Instant } from '@procedureos/contracts';
import type { IntlShape } from 'react-intl';

export type InstantVariant = 'datetime' | 'date';

/**
 * Formats an instant in the provider's locale and time zone. The app sets the effective zone on
 * its `IntlProvider` (design §5.7.5); date-times carry the zone abbreviation (S17-DR-063).
 */
export function formatInstant(intl: IntlShape, instant: Instant, variant: InstantVariant): string {
  return variant === 'date'
    ? intl.formatDate(instant, { year: 'numeric', month: 'short', day: 'numeric' })
    : intl.formatDate(instant, {
        year: 'numeric',
        month: 'short',
        day: 'numeric',
        hour: 'numeric',
        minute: '2-digit',
        timeZoneName: 'short',
      });
}
