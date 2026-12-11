import type { PrefixedId, TenantId } from '../ids.js';
import type { Instant } from '../time.js';
import type { AppContextGrant, PublicationPolicy } from '../tenancy/settings.js';
import type { GrantConstraint, PermissionKey } from './permissions.js';
import type { SodMode, SodRuleKey } from './sod.js';

/** Why an authorization policy version was written (S03 design §3.10). */
export const POLICY_CHANGE_CAUSES = [
  'TENANT_PROVISIONED',
  'ROLE_CHANGED',
  'MEMBER_CHANGED',
  'MAPPING_CHANGED',
  'SOD_CHANGED',
  'DELEGATION_CHANGED',
  'APP_CONTEXT_GRANT_CHANGED',
  'TEMPLATE_UPGRADE',
  'PUBLICATION_POLICY_CHANGED',
] as const;
export type PolicyChangeCause = (typeof POLICY_CHANGE_CAUSES)[number];

export const POLICY_SNAPSHOT_SCHEMA_VERSION = '1';

/** Larger canonical snapshots are stored gzipped (S03 design §3.10). */
export const POLICY_SNAPSHOT_INLINE_MAX_BYTES = 1_048_576;

export type PolicySnapshotRole = {
  readonly id: PrefixedId<'rol'>;
  readonly key: string;
  readonly kind: 'TEMPLATE' | 'CUSTOM';
  readonly status: 'ACTIVE' | 'ARCHIVED';
  readonly permissions: readonly {
    readonly key: PermissionKey;
    readonly constraint: GrantConstraint;
  }[];
};

export type PolicySnapshotMember = {
  readonly id: PrefixedId<'rmb'>;
  readonly target:
    | { readonly kind: 'ROLE'; readonly id: PrefixedId<'rol'> }
    | { readonly kind: 'ROLE_MAPPING'; readonly id: PrefixedId<'rmp'> };
  readonly principal: { readonly type: 'USER' | 'GROUP'; readonly id: string };
  readonly scope:
    { readonly kind: 'TENANT' } | { readonly kind: 'PROCEDURE' | 'ORG_UNIT'; readonly id: string };
  readonly validFrom: Instant;
  readonly validUntil: Instant | null;
  readonly memberDecisionGrant: boolean;
};

export type PolicySnapshotRoleMapping = {
  readonly id: PrefixedId<'rmp'>;
  readonly key: string;
  readonly purpose: 'APPROVAL' | 'TASK' | 'BOTH';
  readonly requiredPermissions: readonly PermissionKey[];
  readonly status: 'ACTIVE' | 'ARCHIVED';
};

export type PolicySnapshotSodPolicy = {
  readonly ruleKey: SodRuleKey;
  readonly scope: { readonly kind: 'TENANT' } | { readonly kind: 'PROCEDURE'; readonly id: string };
  readonly mode: SodMode;
  readonly locked: boolean;
  readonly parameters: Readonly<Record<string, unknown>>;
};

export type DelegationScope =
  | { readonly kind: 'TENANT' }
  | { readonly kind: 'PROCEDURE' | 'EXECUTION'; readonly ids: readonly string[] }
  | { readonly kind: 'ROLE_MAPPING'; readonly keys: readonly string[] };

export type PolicySnapshotDelegation = {
  readonly id: PrefixedId<'dlg'>;
  readonly delegatorAccountId: string;
  readonly delegateAccountId: string;
  readonly permissions: readonly PermissionKey[];
  readonly resourceScope: DelegationScope;
  readonly validFrom: Instant;
  readonly validUntil: Instant;
};

/**
 * The authorization policy a version records (`authorization_policy_versions.content`, S03 design
 * §3.11): active rows only, sorted, without display names or group memberships. The version
 * number lives on the row, not in the content, so an unchanged policy hashes the same and no new
 * version is written (§5.5).
 */
export type PolicySnapshotV1 = {
  readonly schemaVersion: typeof POLICY_SNAPSHOT_SCHEMA_VERSION;
  readonly tenantId: TenantId;
  readonly templateVersion: number;
  readonly roles: readonly PolicySnapshotRole[];
  readonly members: readonly PolicySnapshotMember[];
  readonly roleMappings: readonly PolicySnapshotRoleMapping[];
  readonly sodPolicies: readonly PolicySnapshotSodPolicy[];
  readonly delegations: readonly PolicySnapshotDelegation[];
  readonly appContextGrants: readonly AppContextGrant[];
  readonly publicationPolicy: PublicationPolicy;
};
