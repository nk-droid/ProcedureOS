import { useMemo } from 'react';
import type { ReactElement, ReactNode } from 'react';
import { useIntl } from 'react-intl';
import type { IntlShape } from 'react-intl';
import { UI_KIT_MESSAGES_EN } from './messages.en.js';
import type { UiKitMessageKey } from './messages.en.js';

/** ICU argument values; display-ready (instants are formatted before they reach a message). */
export type MessageValues = Readonly<Record<string, string | number>>;

/** Values that may include elements, such as `<time>` inside a sentence. */
export type RichMessageValues = Readonly<Record<string, string | number | ReactElement>>;

/** A server-provided message reference (`{messageKey, params}` in owner read models, design §4.3). */
export type MessageRef = { readonly messageKey: string; readonly params?: MessageValues };

export type UiKitText = {
  readonly intl: IntlShape;
  /** Formats a ui-kit key; the English default covers an app catalog that lacks the key. */
  readonly t: (key: UiKitMessageKey, values?: MessageValues) => string;
  /** Like `t`, but values may be elements; each element value needs a `key`. */
  readonly rich: (key: UiKitMessageKey, values: RichMessageValues) => ReactNode;
  /** Formats a server-provided message reference from the app catalog. */
  readonly ref: (message: MessageRef) => string;
};

export function useUiKitText(): UiKitText {
  const intl = useIntl();
  return useMemo(
    () => ({
      intl,
      t: (key, values) =>
        intl.formatMessage({ id: key, defaultMessage: UI_KIT_MESSAGES_EN[key] }, values),
      rich: (key, values) =>
        intl.formatMessage({ id: key, defaultMessage: UI_KIT_MESSAGES_EN[key] }, values),
      ref: (message) => intl.formatMessage({ id: message.messageKey }, message.params),
    }),
    [intl],
  );
}
