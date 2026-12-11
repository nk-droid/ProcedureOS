import {
  DEFAULT_REQUIRED_PERMISSIONS,
  ROLE_MAPPING_AGGREGATE,
  roleMappingBindsControlled,
} from '@procedureos/contracts';
import type {
  AuthzFacts,
  Instant,
  PermissionKey,
  RoleMappingPurpose,
} from '@procedureos/contracts';
import { DomainRejection, fieldError, tableAggregateLock } from '@procedureos/kernel';
import type { HandlerContext, ResolvedResource } from '@procedureos/kernel';
import type { StoredRoleMapping } from '../infra/role-mapping-repository.js';

/*
 * What the role-mapping commands and queries share (T03-017): the `role_mapping` lock, required
 * permissions per purpose, and a mapping as an authorization resource.
 */

/** `updateRoleMapping` and `archiveRoleMapping` name the mapping in `expected` (S02-DR-020). */
export const ROLE_MAPPING_LOCK = tableAggregateLock({
  aggregate: ROLE_MAPPING_AGGREGATE,
  table: 'public.role_mappings',
});

/** Code-unit order: the same on every machine, unlike `localeCompare`. */
const compare = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);

/** The keys without duplicates, in code-unit order, as `role_mappings` stores them. */
export const normalizedPermissions = (keys: readonly PermissionKey[]): PermissionKey[] =>
  [...new Set(keys)].sort(compare);

/** The given required permissions, or the purpose's defaults (S03-DR-037), normalized. */
export const requiredPermissionsFor = (
  purpose: RoleMappingPurpose,
  given?: readonly PermissionKey[],
): PermissionKey[] => normalizedPermissions(given ?? DEFAULT_REQUIRED_PERMISSIONS[purpose]);

/** Ordered as `listRoleMappings` pages them. */
export const byMappingKey = (a: StoredRoleMapping, b: StoredRoleMapping): number =>
  compare(a.key, b.key);

/** `ROLE_MAPPING` facts of a mapping, with the grantee of a member being added. */
export function mappingFacts(
  mapping: StoredRoleMapping,
  loadedAt: Instant,
  grantee?: NonNullable<Extract<AuthzFacts, { kind: 'ROLE_MAPPING' }>['grantee']>,
): AuthzFacts {
  return {
    kind: 'ROLE_MAPPING',
    mappingId: mapping.id,
    mappingKey: mapping.key,
    grantsControlled: roleMappingBindsControlled(mapping),
    ...(grantee === undefined ? {} : { grantee }),
    loadedAt,
    loadedBy: 'iam',
  };
}

/** The mapping as the S8 target of a command or query (`roles.manage` on `ROLE_MAPPING`). */
export const mappingResource = (
  mapping: StoredRoleMapping,
  loadedAt: Instant,
  grantee?: Parameters<typeof mappingFacts>[2],
): ResolvedResource => ({
  ref: { kind: 'ROLE_MAPPING', id: mapping.id },
  facts: mappingFacts(mapping, loadedAt, grantee),
});

/** `CONFLICT_STALE_REVISION` unless `expected` named the mapping (S02-DR-020). */
export function lockedMappingRevision(ctx: HandlerContext, mappingId: string): number {
  const locked = ctx.locked.get(`${ROLE_MAPPING_AGGREGATE}:${mappingId}`);
  if (locked === undefined) {
    throw new DomainRejection('CONFLICT_STALE_REVISION', {
      fieldErrors: [fieldError(['expected'], 'STALE')],
      reason: 'ROLE_MAPPING_NOT_EXPECTED',
    });
  }
  return locked.revision;
}

/** Changing an archived mapping, or adding to it, is refused (as for an archived role). */
export function archivedMapping(path: 'key' | 'mappingKey'): DomainRejection {
  return new DomainRejection('VALIDATION_FAILED', {
    fieldErrors: [fieldError(['payload', path], 'CUSTOM:ROLE_MAPPING_ARCHIVED')],
    reason: 'ARCHIVED',
  });
}
