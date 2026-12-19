import type { DraftOrigin } from '@procedureos/contracts';
import type { MessageId } from '../../../app/i18n/messages.js';

/** How a draft came to be, in plain words. */
export const ORIGIN_COPY: Readonly<Record<DraftOrigin, MessageId>> = {
  MANUAL: 'pos.procedures.edit.origin.manual',
  TEMPLATE: 'pos.procedures.edit.origin.manual',
  IMPORT: 'pos.procedures.edit.origin.manual',
  EXTRACTION: 'pos.procedures.edit.origin.extraction',
  CHANGE_REVIEW: 'pos.procedures.edit.origin.update',
  NEW_VERSION: 'pos.procedures.edit.origin.update',
  AGENT_DRAFT: 'pos.procedures.edit.origin.agent',
};
