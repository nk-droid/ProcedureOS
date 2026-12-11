import {
  POLICY_SNAPSHOT_INLINE_MAX_BYTES,
  POLICY_SNAPSHOT_SCHEMA_VERSION,
  canonicalize,
  sha256Of,
} from '@procedureos/contracts';
import type {
  AppContextGrant,
  PolicySnapshotDelegation,
  PolicySnapshotMember,
  PolicySnapshotRole,
  PolicySnapshotRoleMapping,
  PolicySnapshotSodPolicy,
  PolicySnapshotV1,
  PublicationPolicy,
  Sha256,
  TenantId,
} from '@procedureos/contracts';

/** The active policy rows of one tenant, in any order (S03 design §3.11). */
export type PolicySnapshotInput = {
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

/** Code-unit order: the same on every machine, unlike `localeCompare`. */
function compare(a: string, b: string): number {
  if (a === b) return 0;
  return a < b ? -1 : 1;
}

function by<T>(key: (item: T) => string): (a: T, b: T) => number {
  return (a, b) => compare(key(a), key(b));
}

function sorted<T>(items: readonly T[], key: (item: T) => string): T[] {
  return [...items].sort(by(key));
}

function sortedStrings<T extends string>(items: readonly T[]): T[] {
  return [...items].sort(compare);
}

/**
 * Normalizes the rows into a snapshot: every list sorted by a stable key, so the same policy
 * always yields the same canonical JSON and hash regardless of row order.
 */
export function buildPolicySnapshot(input: PolicySnapshotInput): PolicySnapshotV1 {
  return {
    schemaVersion: POLICY_SNAPSHOT_SCHEMA_VERSION,
    tenantId: input.tenantId,
    templateVersion: input.templateVersion,
    roles: sorted(input.roles, (r) => r.id).map((role) => ({
      ...role,
      permissions: sorted(role.permissions, (p) => `${p.key}\u0000${p.constraint}`),
    })),
    members: sorted(input.members, (m) => m.id),
    roleMappings: sorted(input.roleMappings, (m) => m.id).map((mapping) => ({
      ...mapping,
      requiredPermissions: sortedStrings(mapping.requiredPermissions),
    })),
    sodPolicies: sorted(input.sodPolicies, (p) =>
      [p.ruleKey, p.scope.kind, 'id' in p.scope ? p.scope.id : ''].join('\u0000'),
    ),
    delegations: sorted(input.delegations, (d) => d.id).map((delegation) => ({
      ...delegation,
      permissions: sortedStrings(delegation.permissions),
    })),
    appContextGrants: sorted(input.appContextGrants, (g) => g.grantId),
    publicationPolicy: input.publicationPolicy,
  };
}

export type PolicySnapshotDigest = {
  /** RFC 8785 canonical JSON of the snapshot. */
  readonly canonical: string;
  readonly bytes: number;
  /** `sha256:` over `canonical`; recomputable from the stored content. */
  readonly hash: Sha256;
  /** False when the snapshot must be stored gzipped. */
  readonly inline: boolean;
};

export function digestPolicySnapshot(
  snapshot: PolicySnapshotV1,
  inlineMaxBytes: number = POLICY_SNAPSHOT_INLINE_MAX_BYTES,
): PolicySnapshotDigest {
  const canonical = canonicalize(snapshot);
  const bytes = new TextEncoder().encode(canonical).length;
  return { canonical, bytes, hash: sha256Of(canonical), inline: bytes <= inlineMaxBytes };
}
