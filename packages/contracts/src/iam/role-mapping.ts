import type { Instant } from '../time.js';
import type { PermissionKey } from './permissions.js';

/** Role-mapping keys, referenced in PDL as `role-mapping:<key>` (S03-DR-037). */
export const ROLE_MAPPING_KEY_PATTERN = /^[a-z][a-z0-9-]{1,63}$/;

/** `UNMAPPED` (unknown or archived) makes consumers fail closed (S03-DR-038). */
export const ROLE_MAPPING_STATUSES = ['RESOLVED', 'EMPTY', 'UNMAPPED', 'PARTIAL'] as const;
export type RoleMappingStatus = (typeof ROLE_MAPPING_STATUSES)[number];

export type ResolvedPrincipals = {
  readonly mappingKey: string;
  readonly mappingId?: string;
  readonly status: RoleMappingStatus;
  readonly policyVersionId: string;
  readonly resolvedAt: Instant;
  readonly requiredPermissions: readonly PermissionKey[];
  readonly users: readonly {
    readonly accountId: string;
    readonly via: 'DIRECT' | 'GROUP';
    readonly groupId?: string;
    readonly memberDecisionGrant: boolean;
    readonly active: boolean;
  }[];
  readonly groups: readonly {
    readonly groupId: string;
    readonly memberDecisionGrant: boolean;
    readonly expanded: boolean;
    readonly truncated: boolean;
  }[];
};

/**
 * `previewRoleMapping` (S03 design §4.6): a resolution with the display names ProcedureOS has
 * cached or the caller may read (CONFIDENTIAL, presentation only). A name may be missing.
 */
export type RoleMappingPreview = Omit<ResolvedPrincipals, 'users' | 'groups'> & {
  readonly users: readonly (ResolvedPrincipals['users'][number] & {
    readonly displayName?: string;
  })[];
  readonly groups: readonly (ResolvedPrincipals['groups'][number] & {
    readonly displayName?: string;
  })[];
};
