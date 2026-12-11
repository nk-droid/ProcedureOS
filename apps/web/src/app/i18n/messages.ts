import type { MessageFormatElement } from 'react-intl';
import en from '../../i18n/messages/en.json';

/**
 * UI message catalog (S17-DR-062): keys `pos.<area>.<key>`, English source in
 * `src/i18n/messages/en.json`. `MessageId` is derived from that file, so a missing key fails
 * typecheck.
 */
export type MessageId = keyof typeof en;

/** A catalog as react-intl accepts it: source strings or precompiled ICU AST. */
export type MessageCatalog =
  Readonly<Record<MessageId, string>> | Readonly<Record<MessageId, MessageFormatElement[]>>;

export const EN_MESSAGES: MessageCatalog = en;

export function isMessageId(value: string): value is MessageId {
  return Object.prototype.hasOwnProperty.call(EN_MESSAGES, value);
}
