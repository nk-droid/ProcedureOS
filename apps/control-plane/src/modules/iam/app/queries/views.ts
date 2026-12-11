import {
  ACCOUNT_TYPES,
  GRANT_CONSTRAINTS,
  TENANT_USER_STATUSES,
  roleMappingBindsControlled,
} from '@procedureos/contracts';
import type {
  AccountType,
  GrantConstraint,
  Instant,
  PermissionKey,
  PrefixedId,
  RoleAssignmentView,
  RoleMappingMemberView,
  RoleMappingView,
  RoleView,
  TenantUserStatus,
  TenantUserView,
} from '@procedureos/contracts';
import { isPermissionKey } from '@procedureos/contracts';
import { KernelInvariantError } from '@procedureos/kernel';
import type {
  StoredAssignment,
  StoredRole,
  StoredTenantUser,
} from '../../infra/role-assignment-repository.js';
import type {
  StoredMappingMember,
  StoredRoleMapping,
} from '../../infra/role-mapping-repository.js';
import {
  grantsControlled,
  instantOf,
  isEffective,
  principalOf,
  scopeOf,
} from '../role-assignments.js';

/** A stored value the migrations' CHECKs allow but the contracts do not: fail closed. */
function invalid(what: string, value: unknown): never {
  throw new KernelInvariantError('iam.stored_value_invalid', `stored ${what}: ${String(value)}`);
}

function oneOf<const T extends string>(values: readonly T[], value: string, what: string): T {
  return (values as readonly string[]).includes(value) ? (value as T) : invalid(what, value);
}

const permissionKey = (value: string): PermissionKey =>
  isPermissionKey(value) ? value : invalid('permission key', value);

/** Code-unit order, as cursors compare keys. */
export const byKey = (a: StoredRole, b: StoredRole): number =>
  a.key < b.key ? -1 : a.key > b.key ? 1 : 0;

export function roleView(role: StoredRole, activeAssignmentCount: number): RoleView {
  return {
    id: role.id as PrefixedId<'rol'>,
    key: role.key,
    name: role.name,
    description: role.description,
    kind: role.kind,
    ...(role.templateVersion === null ? {} : { templateVersion: role.templateVersion }),
    status: role.status,
    permissions: role.permissions.map((grant) => ({
      key: permissionKey(grant.key),
      constraint: oneOf<GrantConstraint>(GRANT_CONSTRAINTS, grant.constraint, 'grant constraint'),
    })),
    controlled: grantsControlled(role),
    activeAssignmentCount,
    revision: role.revision,
  };
}

export function assignmentView(assignment: StoredAssignment, now: Instant): RoleAssignmentView {
  return {
    id: assignment.id as PrefixedId<'rmb'>,
    roleKey: assignment.roleKey,
    principal: principalOf(assignment),
    ...(assignment.displayName === null ? {} : { displayName: assignment.displayName }),
    scope: scopeOf(assignment),
    validFrom: instantOf(assignment.validFrom),
    ...(assignment.validUntil === null ? {} : { validUntil: instantOf(assignment.validUntil) }),
    status: assignment.status,
    effective: isEffective(assignment, now),
    grantedBy: assignment.grantedBy,
    grantedAt: instantOf(assignment.grantedAt),
    ...(assignment.revokedBy === null ? {} : { revokedBy: assignment.revokedBy }),
    ...(assignment.revokedAt === null ? {} : { revokedAt: instantOf(assignment.revokedAt) }),
    revision: assignment.revision,
  };
}

export const accountTypeOf = (value: string): AccountType =>
  oneOf<AccountType>(ACCOUNT_TYPES, value, 'account type');

export function tenantUserView(user: StoredTenantUser): TenantUserView {
  return {
    accountId: user.accountId,
    accountType: accountTypeOf(user.accountType),
    status: oneOf<TenantUserStatus>(TENANT_USER_STATUSES, user.status, 'user status'),
    ...(user.displayName === null ? {} : { displayName: user.displayName }),
    firstSeenAt: instantOf(user.firstSeenAt),
    ...(user.lastSeenAt === null ? {} : { lastSeenAt: instantOf(user.lastSeenAt) }),
  };
}

export function roleMappingView(
  mapping: StoredRoleMapping,
  activeMemberCount: number,
): RoleMappingView {
  return {
    id: mapping.id as PrefixedId<'rmp'>,
    key: mapping.key,
    name: mapping.name,
    description: mapping.description,
    purpose: mapping.purpose,
    requiredPermissions: mapping.requiredPermissions.map(permissionKey),
    status: mapping.status,
    controlled: roleMappingBindsControlled(mapping),
    activeMemberCount,
    createdBy: mapping.createdBy,
    createdAt: instantOf(mapping.createdAt),
    updatedAt: instantOf(mapping.updatedAt),
    revision: mapping.revision,
  };
}

export function mappingMemberView(
  member: StoredMappingMember,
  now: Instant,
): RoleMappingMemberView {
  return {
    id: member.id as PrefixedId<'rmb'>,
    principal: { type: member.principalType, id: member.principalId },
    ...(member.displayName === null ? {} : { displayName: member.displayName }),
    memberDecisionGrant: member.memberDecisionGrant,
    validFrom: instantOf(member.validFrom),
    ...(member.validUntil === null ? {} : { validUntil: instantOf(member.validUntil) }),
    status: member.status,
    effective: isEffective(member, now),
    grantedBy: member.grantedBy,
    grantedAt: instantOf(member.grantedAt),
    ...(member.revokedBy === null ? {} : { revokedBy: member.revokedBy }),
    ...(member.revokedAt === null ? {} : { revokedAt: instantOf(member.revokedAt) }),
    revision: member.revision,
  };
}
