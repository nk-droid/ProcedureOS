import type { ReactNode } from 'react';
import { IntlProvider } from 'react-intl';
import { EN_MESSAGES } from './messages.js';

/**
 * FormatJS provider for every entry. Message IDs are typed (`MessageId`), so react-intl's
 * missing-message reports are not expected; they are dropped instead of logged to the console.
 */
export function PosIntlProvider({
  locale = 'en',
  timeZone = 'UTC',
  children,
}: {
  locale?: string;
  timeZone?: string;
  children: ReactNode;
}): React.JSX.Element {
  return (
    <IntlProvider
      locale={locale}
      defaultLocale="en"
      timeZone={timeZone}
      messages={EN_MESSAGES}
      onError={ignoreIntlError}
    >
      {children}
    </IntlProvider>
  );
}

function ignoreIntlError(): void {
  // Intentionally empty: see the component comment.
}
