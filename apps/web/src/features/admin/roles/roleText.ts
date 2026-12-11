import type { AssignmentScope, GrantConstraint, RolePrincipalType } from '@procedureos/contracts';
import { useT } from '../../../app/i18n/Msg.js';
import type { MessageId } from '../../../app/i18n/messages.js';
import { roleTemplateNameId } from '../../../app/i18n/roleNames.js';

/** A role's display name: localized for template roles, the tenant's own name otherwise. */
export function useRoleName(): (role: { readonly key: string; readonly name: string }) => string {
  const t = useT();
  return (role) => {
    const id = roleTemplateNameId(role.key);
    return id === undefined ? role.name : t(id);
  };
}

export const PRINCIPAL_TYPE_LABELS: Readonly<Record<RolePrincipalType, MessageId>> = {
  USER: 'pos.admin.roles.principal.user',
  GROUP: 'pos.admin.roles.principal.group',
};

export function scopeLabel(scope: AssignmentScope): {
  readonly id: MessageId;
  readonly values?: Readonly<Record<string, string>>;
} {
  switch (scope.kind) {
    case 'TENANT':
      return { id: 'pos.admin.roles.scope.tenant' };
    case 'PROCEDURE':
      return { id: 'pos.admin.roles.scope.procedure', values: { id: scope.id } };
  }
}

/** How far a granted permission reaches (S03 grant constraints). */
export const CONSTRAINT_LABELS: Readonly<Record<GrantConstraint, MessageId>> = {
  ANY: 'pos.admin.roles.constraint.any',
  OWNED: 'pos.admin.roles.constraint.owned',
  PARTICIPATING: 'pos.admin.roles.constraint.participating',
  ASSIGNED: 'pos.admin.roles.constraint.assigned',
  SELF: 'pos.admin.roles.constraint.self',
};
