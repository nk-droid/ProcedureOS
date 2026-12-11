import { useMemo } from 'react';
import type { ReactNode } from 'react';
import { IntlProvider } from 'react-intl';
import { DEFAULT_LOCALE, PSEUDO_LOCALE } from './locale.js';
import { EN_MESSAGES } from './messages.js';
import type { MessageCatalog } from './messages.js';
import { pseudoLocalize } from './pseudo.js';

/** The catalog for a resolved message locale; `en-XA` exists in development builds only. */
export function catalogFor(messagesLocale: string): MessageCatalog {
  return import.meta.env.DEV && messagesLocale === PSEUDO_LOCALE
    ? pseudoLocalize(EN_MESSAGES)
    : EN_MESSAGES;
}

/**
 * FormatJS provider for every entry: `locale` formats dates and numbers, `messagesLocale` picks
 * the catalog and `timeZone` is the effective timezone (S17-DR-063). Message IDs are typed
 * (`MessageId`), so react-intl's missing-message reports are not expected; they are dropped
 * instead of logged to the console.
 */
export function PosIntlProvider({
  locale = DEFAULT_LOCALE,
  messagesLocale = DEFAULT_LOCALE,
  timeZone = 'UTC',
  children,
}: {
  locale?: string;
  messagesLocale?: string;
  timeZone?: string;
  children: ReactNode;
}): React.JSX.Element {
  const messages = useMemo(() => catalogFor(messagesLocale), [messagesLocale]);
  return (
    <IntlProvider
      locale={locale}
      defaultLocale={DEFAULT_LOCALE}
      timeZone={timeZone}
      messages={messages}
      onError={ignoreIntlError}
    >
      {children}
    </IntlProvider>
  );
}

function ignoreIntlError(): void {
  // Intentionally empty: see the component comment.
}
