import { describe, expect, it } from 'vitest';
import type { CapabilityMap } from './capabilities.js';
import {
  GetMyCapabilitiesParams,
  GetMyCapabilitiesResult,
  MAX_CAPABILITY_RESOURCES,
} from './commands.js';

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
    tenant: { 'procedure.create': 'ALLOWED', 'tenant.admin': 'DENIED' },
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
    const resources = [
      { ref: { kind: 'APPROVAL', id: 'a' }, actions: { 'execution.read': action } },
    ];
    expect(valid({ resources })).toBe(false);
  });
});
