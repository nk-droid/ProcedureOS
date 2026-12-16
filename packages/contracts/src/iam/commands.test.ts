import { describe, expect, it } from 'vitest';
import type { CapabilityMap } from './capabilities.js';
import {
  GetMyCapabilitiesParams,
  GetMyCapabilitiesResult,
  MAX_CAPABILITY_RESOURCES,
  PreviewRoleMappingParams,
  PreviewRoleMappingResult,
} from './commands.js';
import type { RoleMappingPreview } from './role-mapping.js';

const ref = (i: number) => ({ kind: 'EXECUTION', id: `run_${String(i)}` });

describe('getMyCapabilities params (S03-DR-049)', () => {
  it('accepts up to 100 resource refs', () => {
    const resources = Array.from({ length: MAX_CAPABILITY_RESOURCES }, (_, i) => ref(i));
    expect(GetMyCapabilitiesParams.safeParse({ resources, includeTenant: true }).success).toBe(
      true,
    );
  });

  it('rejects 101 refs, unknown kinds and unknown keys (E23)', () => {
    const resources = Array.from({ length: MAX_CAPABILITY_RESOURCES + 1 }, (_, i) => ref(i));
    expect(GetMyCapabilitiesParams.safeParse({ resources }).success).toBe(false);
    const unknownKind = { resources: [{ kind: 'NOPE', id: 'x' }] };
    expect(GetMyCapabilitiesParams.safeParse(unknownKind).success).toBe(false);
    const unknownKey = { resources: [], tenantId: 'tnt_x' };
    expect(GetMyCapabilitiesParams.safeParse(unknownKey).success).toBe(false);
  });
});

describe('getMyCapabilities result', () => {
  const map: CapabilityMap = {
    policyVersionId: 'apv_01JF0000000000000000000009',
    evaluatedAt: '2026-12-11T10:00:00.000Z' as CapabilityMap['evaluatedAt'],
    principal: 'user:acc-1',
    tenant: {
      'procedure.create': 'ALLOWED',
      'tenant.admin': 'DENIED',
      'execution.read': 'CONDITIONAL',
    },
    resources: [
      {
        ref: { kind: 'APPROVAL', id: 'apr_1' },
        actions: {
          'execution.read': { state: 'ALLOWED' },
          'approval.decide': {
            state: 'SOD_BLOCKED',
            reasonKey: 'pos.authz.sodRequesterSelfApproval',
            remediationRoleKey: 'finance-approvers',
          },
          'execution.manage': {
            state: 'DENIED',
            reasonKey: 'pos.authz.noGrant',
            remediationRoleKey: 'OPERATIONS_MANAGER',
          },
        },
      },
    ],
    omittedCount: 2,
  };

  it('accepts a capability map', () => {
    expect(GetMyCapabilitiesResult.parse(map)).toEqual(map);
  });

  it('rejects unknown permissions, states and free-text reasons', () => {
    const valid = (patch: Record<string, unknown>) =>
      GetMyCapabilitiesResult.safeParse({ ...map, ...patch }).success;
    expect(valid({ tenant: { 'tenant.nope': 'ALLOWED' } })).toBe(false);
    expect(valid({ tenant: { 'tenant.admin': 'MAYBE' } })).toBe(false);
    const action = { state: 'DENIED', reasonKey: 'Your request for Acme failed' };
    // CONDITIONAL is tenant-level only: a resource's actions are always decided.
    const conditional = [
      {
        ref: { kind: 'APPROVAL', id: 'a' },
        actions: { 'execution.read': { state: 'CONDITIONAL' } },
      },
    ];
    expect(valid({ resources: conditional })).toBe(false);
    const resources = [
      { ref: { kind: 'APPROVAL', id: 'a' }, actions: { 'execution.read': action } },
    ];
    expect(valid({ resources })).toBe(false);
  });
});

describe('previewRoleMapping params (S03-DR-037)', () => {
  it('accepts a lowercase key with optional expansion', () => {
    expect(PreviewRoleMappingParams.parse({ mappingKey: 'finance-approvers' })).toEqual({
      mappingKey: 'finance-approvers',
    });
    const expand = { mappingKey: 'finance-approvers', expandGroups: true };
    expect(PreviewRoleMappingParams.parse(expand)).toEqual(expand);
  });

  it('rejects case variants, malformed keys and unknown fields', () => {
    for (const mappingKey of ['Finance-Approvers', 'FINANCE', '1finance', 'f', 'a'.repeat(65)]) {
      expect(PreviewRoleMappingParams.safeParse({ mappingKey }).success).toBe(false);
    }
    const extra = { mappingKey: 'finance-approvers', at: '2026-12-11T10:00:00.000Z' };
    expect(PreviewRoleMappingParams.safeParse(extra).success).toBe(false);
  });
});

describe('previewRoleMapping result', () => {
  const preview: RoleMappingPreview = {
    mappingKey: 'finance-approvers',
    mappingId: 'rmp_01JF0000000000000000000001',
    status: 'PARTIAL',
    policyVersionId: 'apv_01JF0000000000000000000009',
    resolvedAt: '2026-12-11T10:00:00.000Z' as RoleMappingPreview['resolvedAt'],
    requiredPermissions: ['approval.decide'],
    users: [
      {
        accountId: '557058:f',
        via: 'DIRECT',
        memberDecisionGrant: false,
        active: true,
        displayName: 'F. Approver',
      },
      {
        accountId: '557058:g1',
        via: 'GROUP',
        groupId: 'grp-g',
        memberDecisionGrant: true,
        active: true,
      },
    ],
    groups: [
      { groupId: 'grp-g', memberDecisionGrant: true, expanded: true, truncated: true },
      { groupId: 'grp-h', memberDecisionGrant: false, expanded: false, truncated: false },
    ],
  };

  it('accepts a preview', () => {
    expect(PreviewRoleMappingResult.parse(preview)).toEqual(preview);
  });

  it('rejects unknown statuses, permissions and fields', () => {
    const valid = (patch: Record<string, unknown>) =>
      PreviewRoleMappingResult.safeParse({ ...preview, ...patch }).success;
    expect(valid({ status: 'MAYBE' })).toBe(false);
    expect(valid({ requiredPermissions: ['approval.nope'] })).toBe(false);
    expect(valid({ users: [{ ...preview.users[0], email: 'f@example.com' }] })).toBe(false);
    expect(valid({ groups: [{ ...preview.groups[0], displayName: 'x'.repeat(257) }] })).toBe(false);
  });
});
