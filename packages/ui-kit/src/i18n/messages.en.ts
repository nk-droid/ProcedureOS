import { STATUS_MESSAGES_EN } from './statusMessages.en.js';
import type { StatusMessageKey } from '../tokens/statusTones.js';

/**
 * English defaults for ui-kit copy (S17-DR-062: `pos.<area>.<key>`). ui-kit renders through
 * react-intl and never hard-codes text; the app merges `UI_KIT_MESSAGES_EN` into its catalog
 * (`apps/web/src/i18n/messages/en.json`) so ui-kit keys compile with the rest.
 */
const COMPONENT_MESSAGES_EN = {
  'pos.status.unrecognized': 'Unrecognized status ({value})',

  'pos.shell.dataOrigin.namespace': '(namespace {namespace})',
  'pos.shell.namespaceBanner.title': 'Demo data on this page',
  'pos.shell.namespaceBanner.body':
    'Some records here come from the demo namespaces below. They are not operational records.',
  'pos.shell.namespaceBanner.item': '{label} ({namespace})',

  'pos.shell.correlationId.label': 'Correlation ID',
  'pos.shell.correlationId.copy': 'Copy correlation ID',
  'pos.shell.correlationId.copied': 'Correlation ID copied',
  'pos.shell.correlationId.copyFailed': 'Copy failed. Select the ID and copy it manually.',
} as const satisfies Record<string, string>;

export type UiKitMessageKey = StatusMessageKey | keyof typeof COMPONENT_MESSAGES_EN;

/** Every ui-kit message key with its English default. */
export const UI_KIT_MESSAGES_EN: Readonly<Record<UiKitMessageKey, string>> = {
  ...STATUS_MESSAGES_EN,
  ...COMPONENT_MESSAGES_EN,
};
