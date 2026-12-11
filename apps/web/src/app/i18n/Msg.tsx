import { FormattedMessage, useIntl } from 'react-intl';
import type { PrimitiveType } from 'react-intl';
import type { MessageId } from './messages.js';

export type MessageValues = Readonly<Record<string, PrimitiveType>>;

/** Renders a catalog message; the typed `id` keeps literal UI text out of JSX (S17-DR-062). */
export function Msg({ id, values }: { id: MessageId; values?: MessageValues }): React.JSX.Element {
  return <FormattedMessage id={id} {...(values === undefined ? {} : { values })} />;
}

/** Plain-string formatter for attributes such as `aria-label`. */
export function useT(): (id: MessageId, values?: MessageValues) => string {
  const intl = useIntl();
  return (id, values) => intl.formatMessage({ id }, values);
}
