import { useMemo } from 'react';
import type { ReactElement, ReactNode } from 'react';
import { useIntl } from 'react-intl';
import type { IntlShape } from 'react-intl';
import { resolveStatus } from '../tokens/statusTones.js';
import type { StatusDomain } from '../tokens/statusTones.js';
import { UI_KIT_MESSAGES_EN } from './messages.en.js';
import type { UiKitMessageKey } from './messages.en.js';

/** ICU argument values; display-ready (instants are formatted before they reach a message). */
export type MessageValues = Readonly<Record<string, string | number>>;

/** Values that may include elements, such as `<time>` inside a sentence. */
export type RichMessageValues = Readonly<Record<string, string | number | ReactElement>>;

/** A server-provided message reference (`{messageKey, params}` in owner read models, design §4.3). */
export type MessageRef = { readonly messageKey: string; readonly params?: MessageValues };

/** Formats a ui-kit key; the English default covers an app catalog that lacks the key. */
export function formatUiKitMessage(
  intl: IntlShape,
  key: UiKitMessageKey,
  values?: MessageValues,
): string {
  return intl.formatMessage({ id: key, defaultMessage: UI_KIT_MESSAGES_EN[key] }, values);
}

/** Formats a server-provided message reference from the app catalog. */
export function formatMessageRef(intl: IntlShape, message: MessageRef): string {
  return intl.formatMessage({ id: message.messageKey }, message.params);
}

/** A status value's label; an unrecognized value reads "Unrecognized status (‹value›)" (E-21). */
export function formatStatusLabel(intl: IntlShape, domain: StatusDomain, value: string): string {
  const status = resolveStatus(domain, value);
  return status.known
    ? formatUiKitMessage(intl, status.messageKey)
    : formatUiKitMessage(intl, 'pos.status.unrecognized', { value });
}

export type UiKitText = {
  readonly intl: IntlShape;
  readonly t: (key: UiKitMessageKey, values?: MessageValues) => string;
  /** Like `t`, but values may be elements; each element value needs a `key`. */
  readonly rich: (key: UiKitMessageKey, values: RichMessageValues) => ReactNode;
  readonly ref: (message: MessageRef) => string;
};

export function useUiKitText(): UiKitText {
  const intl = useIntl();
  return useMemo(
    () => ({
      intl,
      t: (key, values) => formatUiKitMessage(intl, key, values),
      rich: (key, values) =>
        intl.formatMessage({ id: key, defaultMessage: UI_KIT_MESSAGES_EN[key] }, values),
      ref: (message) => formatMessageRef(intl, message),
    }),
    [intl],
  );
}
