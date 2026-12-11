import { DEFAULT_PUBLICATION_POLICY, canonicalize, sha256Of } from '@procedureos/contracts';
import type { Instant, PolicySnapshotV1, TenantId } from '@procedureos/contracts';
import { describe, expect, it } from 'vitest';
import { buildPolicySnapshot, digestPolicySnapshot } from './policy-snapshot.js';
import type { PolicySnapshotInput } from './policy-snapshot.js';

const TENANT = 'tnt_01JF0000000000000000000001' as TenantId;
const AT = '2026-12-11T09:30:00.000Z' as Instant;

const input: PolicySnapshotInput = {
  tenantId: TENANT,
  templateVersion: 1,
  roles: [
    {
      id: 'rol_01JF0000000000000000000002',
      key: 'AUDITOR',
      kind: 'TEMPLATE',
      status: 'ACTIVE',
      permissions: [
        { key: 'execution.read', constraint: 'ANY' },
        { key: 'audit.read', constraint: 'ANY' },
      ],
    },
    {
      id: 'rol_01JF0000000000000000000001',
      key: 'ORG_ADMIN',
      kind: 'TEMPLATE',
      status: 'ACTIVE',
      permissions: [{ key: 'tenant.admin', constraint: 'ANY' }],
    },
  ],
  members: [
    {
      id: 'rmb_01JF0000000000000000000009',
      target: { kind: 'ROLE', id: 'rol_01JF0000000000000000000001' },
      principal: { type: 'USER', id: '557058:admin' },
      scope: { kind: 'TENANT' },
      validFrom: AT,
      validUntil: null,
      memberDecisionGrant: false,
    },
    {
      id: 'rmb_01JF0000000000000000000003',
      target: { kind: 'ROLE_MAPPING', id: 'rmp_01JF0000000000000000000004' },
      principal: { type: 'GROUP', id: 'group-quality' },
      scope: { kind: 'PROCEDURE', id: 'prc_01JF0000000000000000000005' },
      validFrom: AT,
      validUntil: '2027-01-01T00:00:00.000Z' as Instant,
      memberDecisionGrant: true,
    },
  ],
  roleMappings: [
    {
      id: 'rmp_01JF0000000000000000000004',
      key: 'quality-approvers',
      purpose: 'APPROVAL',
      requiredPermissions: ['evidence.assess', 'approval.decide'],
      status: 'ACTIVE',
    },
  ],
  sodPolicies: [
    {
      ruleKey: 'PERFORMER_SOLE_APPROVER',
      scope: { kind: 'TENANT' },
      mode: 'ENFORCE',
      locked: true,
      parameters: {},
    },
    {
      ruleKey: 'AUTHOR_SELF_PUBLISH',
      scope: { kind: 'PROCEDURE', id: 'prc_01JF0000000000000000000005' },
      mode: 'DISABLED',
      locked: false,
      parameters: {},
    },
    {
      ruleKey: 'AUTHOR_SELF_PUBLISH',
      scope: { kind: 'TENANT' },
      mode: 'ENFORCE',
      locked: false,
      parameters: { minIndependentApprovals: 1 },
    },
  ],
  delegations: [],
  appContextGrants: [],
  publicationPolicy: DEFAULT_PUBLICATION_POLICY,
};

/** The same rows in reverse order, nested lists included. */
function reversed(source: PolicySnapshotInput): PolicySnapshotInput {
  return {
    ...source,
    roles: [...source.roles]
      .reverse()
      .map((role) => ({ ...role, permissions: [...role.permissions].reverse() })),
    members: [...source.members].reverse(),
    roleMappings: source.roleMappings.map((mapping) => ({
      ...mapping,
      requiredPermissions: [...mapping.requiredPermissions].reverse(),
    })),
    sodPolicies: [...source.sodPolicies].reverse(),
  };
}

describe('buildPolicySnapshot', () => {
  it('sorts every list by a stable key', () => {
    const snapshot = buildPolicySnapshot(input);
    expect(snapshot.schemaVersion).toBe('1');
    expect(snapshot.roles.map((r) => r.key)).toEqual(['ORG_ADMIN', 'AUDITOR']);
    expect(snapshot.roles[1]?.permissions.map((p) => p.key)).toEqual([
      'audit.read',
      'execution.read',
    ]);
    expect(snapshot.members.map((m) => m.id.slice(-1))).toEqual(['3', '9']);
    expect(snapshot.roleMappings[0]?.requiredPermissions).toEqual([
      'approval.decide',
      'evidence.assess',
    ]);
    expect(snapshot.sodPolicies.map((p) => [p.ruleKey, p.scope.kind])).toEqual([
      ['AUTHOR_SELF_PUBLISH', 'PROCEDURE'],
      ['AUTHOR_SELF_PUBLISH', 'TENANT'],
      ['PERFORMER_SOLE_APPROVER', 'TENANT'],
    ]);
  });

  it('hashes the same policy the same regardless of row order', () => {
    const a = digestPolicySnapshot(buildPolicySnapshot(input));
    const b = digestPolicySnapshot(buildPolicySnapshot(reversed(input)));
    expect(b.hash).toBe(a.hash);
    expect(b.canonical).toBe(a.canonical);
  });

  it('hashes a different policy differently', () => {
    const changed: PolicySnapshotInput = {
      ...input,
      members: input.members.map((m, i) => (i === 0 ? { ...m, memberDecisionGrant: true } : m)),
    };
    expect(digestPolicySnapshot(buildPolicySnapshot(changed)).hash).not.toBe(
      digestPolicySnapshot(buildPolicySnapshot(input)).hash,
    );
  });
});

describe('digestPolicySnapshot', () => {
  const snapshot: PolicySnapshotV1 = buildPolicySnapshot(input);

  it('hashes the RFC 8785 canonical JSON, so the stored content can be re-verified', () => {
    const digest = digestPolicySnapshot(snapshot);
    expect(digest.canonical).toBe(canonicalize(snapshot));
    expect(digest.hash).toBe(sha256Of(digest.canonical));
    expect(digest.bytes).toBe(new TextEncoder().encode(digest.canonical).length);
  });

  it('stores inline up to the limit and gzipped beyond it', () => {
    const { bytes } = digestPolicySnapshot(snapshot);
    expect(digestPolicySnapshot(snapshot, bytes).inline).toBe(true);
    expect(digestPolicySnapshot(snapshot, bytes - 1).inline).toBe(false);
    expect(digestPolicySnapshot(snapshot).inline).toBe(true);
  });
});
