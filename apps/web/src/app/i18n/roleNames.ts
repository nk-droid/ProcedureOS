import type { RoleTemplateKey } from '@procedureos/contracts';
import type { MessageId } from './messages.js';

/**
 * Localized names of the role templates. The server sends English names; clients localize
 * template roles by key (S03-DR-032). Custom roles (R2) show the name the tenant gave them.
 */
export const ROLE_TEMPLATE_NAME_IDS = {
  ORG_ADMIN: 'pos.role.orgAdmin',
  INTEGRATION_ADMIN: 'pos.role.integrationAdmin',
  PROCEDURE_OWNER: 'pos.role.procedureOwner',
  PROCEDURE_AUTHOR: 'pos.role.procedureAuthor',
  PROCEDURE_REVIEWER: 'pos.role.procedureReviewer',
  PUBLISHER_CONTROL_OWNER: 'pos.role.publisherControlOwner',
  OPERATIONS_MANAGER: 'pos.role.operationsManager',
  PARTICIPANT: 'pos.role.participant',
  APPROVER: 'pos.role.approver',
  AUDITOR: 'pos.role.auditor',
  PROCESS_ANALYST: 'pos.role.processAnalyst',
} as const satisfies Record<RoleTemplateKey, MessageId>;

export function isRoleTemplateKey(key: string): key is RoleTemplateKey {
  return Object.hasOwn(ROLE_TEMPLATE_NAME_IDS, key);
}

/** The message naming a template role, or `undefined` for other keys. */
export function roleTemplateNameId(key: string): MessageId | undefined {
  return isRoleTemplateKey(key) ? ROLE_TEMPLATE_NAME_IDS[key] : undefined;
}
