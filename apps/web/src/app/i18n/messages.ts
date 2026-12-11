import type { MessageFormatElement } from 'react-intl';
import type { UiKitMessageKey } from '@procedureos/ui-kit';
import en from '../../i18n/messages/en.json';

/**
 * UI message catalog (S17-DR-062): keys `pos.<area>.<key>`, English source in
 * `src/i18n/messages/en.json` plus the ui-kit messages, which the build merges into the English
 * catalog. `MessageId` is derived from both, so a missing key fails typecheck. The build and the
 * test runner import the catalog precompiled to ICU AST (`vite-plugins/messages.ts`), so no
 * message is parsed at run time.
 */
export type MessageId = keyof typeof en | UiKitMessageKey;

/** A precompiled catalog as react-intl accepts it. */
export type MessageCatalog = Readonly<Record<MessageId, MessageFormatElement[]>>;

/** The import is typed from the JSON source; at run time each value is the compiled AST. */
export const EN_MESSAGES = en as unknown as MessageCatalog;

export function isMessageId(value: string): value is MessageId {
  return Object.prototype.hasOwnProperty.call(EN_MESSAGES, value);
}
