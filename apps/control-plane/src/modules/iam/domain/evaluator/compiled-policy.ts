import { TENANT_ADMIN_IMPLIES } from '@procedureos/contracts';
import type {
  GrantConstraint,
  Instant,
  PermissionKey,
  PolicySnapshotMember,
  PolicySnapshotSodPolicy,
  PolicySnapshotV1,
  PrefixedId,
  TenantId,
} from '@procedureos/contracts';

export type MemberScope = PolicySnapshotMember['scope'];

/** A permission one role membership gives one principal. */
export type CompiledGrant = {
  readonly roleKey: string;
  readonly constraint: GrantConstraint;
  readonly scope: MemberScope;
  readonly validFrom: Instant;
  readonly validUntil: Instant | null;
};

export type GroupGrant = { readonly groupId: string; readonly grant: CompiledGrant };

export type CompiledMappingMember = {
  readonly principal: PolicySnapshotMember['principal'];
  readonly scope: MemberScope;
  readonly memberDecisionGrant: boolean;
  readonly validFrom: Instant;
  readonly validUntil: Instant | null;
};

export type CompiledMapping = {
  readonly id: PrefixedId<'rmp'>;
  readonly key: string;
  readonly requiredPermissions: readonly PermissionKey[];
  readonly members: readonly CompiledMappingMember[];
};

/**
 * A policy version indexed for evaluation (S03 design §9): grants by user and by permission,
 * group grants by permission, active role mappings by key. Archived roles and mappings grant
 * nothing; validity intervals are checked at evaluation time.
 */
export type CompiledPolicy = {
  readonly tenantId: TenantId;
  readonly versionId: PrefixedId<'apv'>;
  readonly versionNo: number;
  readonly userGrants: ReadonlyMap<string, ReadonlyMap<PermissionKey, readonly CompiledGrant[]>>;
  readonly groupGrants: ReadonlyMap<PermissionKey, readonly GroupGrant[]>;
  readonly mappings: ReadonlyMap<string, CompiledMapping>;
  readonly sodPolicies: readonly PolicySnapshotSodPolicy[];
};

/** `tenant.admin` carries the administrative keys it implies (S03-DR-035). */
function expand(key: PermissionKey): readonly PermissionKey[] {
  return key === 'tenant.admin' ? [key, ...TENANT_ADMIN_IMPLIES] : [key];
}

function push<K, V>(map: Map<K, V[]>, key: K, value: V): void {
  const list = map.get(key);
  if (list === undefined) map.set(key, [value]);
  else list.push(value);
}

export function compilePolicy(
  snapshot: PolicySnapshotV1,
  version: { readonly id: PrefixedId<'apv'>; readonly no: number },
): CompiledPolicy {
  const roles = new Map(
    snapshot.roles.filter((role) => role.status === 'ACTIVE').map((role) => [role.id, role]),
  );
  const mappingMembers = new Map<string, CompiledMappingMember[]>();
  const userGrants = new Map<string, Map<PermissionKey, CompiledGrant[]>>();
  const groupGrants = new Map<PermissionKey, GroupGrant[]>();

  for (const member of snapshot.members) {
    const { principal, scope, validFrom, validUntil } = member;
    if (member.target.kind === 'ROLE_MAPPING') {
      push(mappingMembers, member.target.id, {
        principal,
        scope,
        memberDecisionGrant: member.memberDecisionGrant,
        validFrom,
        validUntil,
      });
      continue;
    }
    const role = roles.get(member.target.id);
    if (role === undefined) continue;
    for (const permission of role.permissions) {
      for (const key of expand(permission.key)) {
        const grant: CompiledGrant = {
          roleKey: role.key,
          constraint: key === permission.key ? permission.constraint : 'ANY',
          scope,
          validFrom,
          validUntil,
        };
        if (principal.type === 'GROUP') {
          push(groupGrants, key, { groupId: principal.id, grant });
        } else {
          let byPermission = userGrants.get(principal.id);
          if (byPermission === undefined) {
            byPermission = new Map();
            userGrants.set(principal.id, byPermission);
          }
          push(byPermission, key, grant);
        }
      }
    }
  }

  const mappings = new Map<string, CompiledMapping>();
  for (const mapping of snapshot.roleMappings) {
    if (mapping.status !== 'ACTIVE') continue;
    mappings.set(mapping.key, {
      id: mapping.id,
      key: mapping.key,
      requiredPermissions: mapping.requiredPermissions,
      members: mappingMembers.get(mapping.id) ?? [],
    });
  }

  return {
    tenantId: snapshot.tenantId,
    versionId: version.id,
    versionNo: version.no,
    userGrants,
    groupGrants,
    mappings,
    sodPolicies: snapshot.sodPolicies,
  };
}
