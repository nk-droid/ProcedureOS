import { FormattedMessage, useIntl } from 'react-intl';
import type { IntlShape } from 'react-intl';
import { Msg } from '../i18n/Msg.js';
import type { MessageId } from '../i18n/messages.js';
import { relativeTimeParts } from '../query/polling.js';
import { useNow } from './useNow.js';

/*
 * Local placeholder for the ui-kit `PosTime` (design §4.1, T17-007); replace when apps/web adopts
 * ui-kit. Instants are stored in UTC and rendered in the effective timezone of the surrounding
 * `PosIntlProvider` (S17-DR-063); `dateTime` is always the UTC ISO value (NFR-UX-003).
 */

export type PosTimeVariant = 'datetime' | 'date' | 'relative' | 'interval';

export type PosTimeProps = {
  /** UTC ISO-8601 instant. */
  readonly instant: string;
  readonly variant?: PosTimeVariant;
  /** End of a half-open interval `[instant, until)`; required for `interval`. */
  readonly until?: string;
  /** Show the zone abbreviation: decision, expiry and effective times (S17-DR-063). */
  readonly showZone?: boolean;
  /** Clock for `relative`; defaults to now. */
  readonly now?: number;
};

const INTERVAL_MESSAGE: MessageId = 'pos.time.interval';

export function toUtcIso(instant: string): string {
  return new Date(instant).toISOString();
}

function absolute(intl: IntlShape, instant: string, showZone: boolean, dateOnly = false): string {
  return intl.formatDate(new Date(instant), {
    year: 'numeric',
    month: 'short',
    day: 'numeric',
    ...(dateOnly ? {} : { hour: '2-digit', minute: '2-digit' }),
    ...(showZone ? { timeZoneName: 'short' } : {}),
  });
}

function UtcTime({ instant, text }: { instant: string; text: string }): React.JSX.Element {
  return <time dateTime={toUtcIso(instant)}>{text}</time>;
}

export function PosTime({
  instant,
  variant = 'datetime',
  until,
  showZone = false,
  now,
}: PosTimeProps): React.JSX.Element {
  const intl = useIntl();
  const clock = useNow(30_000);
  switch (variant) {
    case 'date':
      return <UtcTime instant={instant} text={absolute(intl, instant, false, true)} />;
    case 'datetime':
      return <UtcTime instant={instant} text={absolute(intl, instant, showZone)} />;
    case 'relative': {
      const { value, unit } = relativeTimeParts(Date.parse(instant), now ?? clock);
      const full = absolute(intl, instant, true);
      return (
        <time dateTime={toUtcIso(instant)} title={full}>
          {intl.formatRelativeTime(value, unit, { numeric: 'auto' })}
          <span className="pos-visually-hidden">
            <Msg id="pos.time.absoluteSuffix" values={{ absolute: full }} />
          </span>
        </time>
      );
    }
    case 'interval':
      return (
        <span className="pos-time-interval">
          <FormattedMessage
            id={INTERVAL_MESSAGE}
            values={{
              from: <UtcTime instant={instant} text={absolute(intl, instant, showZone)} />,
              until:
                until === undefined ? null : (
                  <UtcTime instant={until} text={absolute(intl, until, showZone)} />
                ),
            }}
          />
        </span>
      );
  }
}
