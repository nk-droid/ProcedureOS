import type { ReactNode } from 'react';
import { IntlProvider, useIntl } from 'react-intl';
import type { TimeFormat } from '@procedureos/contracts';
import { usePosQuery } from '../query/usePosQuery.js';
import { isValidTimeZone } from './locale.js';

/**
 * Applies the tenant's presentation settings to every time the workspace renders (design
 * §5.7.5): the tenant timezone ranks above the Forge context's (no user preference exists yet),
 * and the tenant time format sets the hour cycle. Instants stay UTC: only how they are shown
 * changes, so saving a new timezone re-renders times without touching stored values. Until the
 * settings load, or if they cannot, the entry's own settings stay in force. The tenant date
 * format is not applied yet: `PosTime` has one date style.
 */

const HOUR_CYCLES: Readonly<Record<TimeFormat, 'h12' | 'h23'>> = { H12: 'h12', H24: 'h23' };

/** `locale` with the tenant's hour cycle (`en` → `en-u-hc-h23`). */
export function withHourCycle(locale: string, timeFormat: TimeFormat | undefined): string {
  if (timeFormat === undefined) return locale;
  try {
    return new Intl.Locale(locale, { hourCycle: HOUR_CYCLES[timeFormat] }).toString();
  } catch {
    return locale;
  }
}

export function TenantIntlProvider({ children }: { children: ReactNode }): React.JSX.Element {
  const parent = useIntl();
  const settings = usePosQuery('getTenantSettings', {}).data?.result;
  const timeZone = isValidTimeZone(settings?.timezone) ? settings.timezone : parent.timeZone;
  const locale = withHourCycle(parent.locale, settings?.timeFormat);
  if (timeZone === parent.timeZone && locale === parent.locale) return <>{children}</>;
  return (
    <IntlProvider
      locale={locale}
      defaultLocale={parent.defaultLocale}
      messages={parent.messages}
      {...(timeZone === undefined ? {} : { timeZone })}
      onError={parent.onError}
    >
      {children}
    </IntlProvider>
  );
}
