import { describe, expect, it } from 'vitest';
import {
  AddRoleMappingMemberPayload,
  ArchiveRoleMappingPayload,
  CreateRoleMappingPayload,
  DEFAULT_REQUIRED_PERMISSIONS,
  GetRoleMappingParams,
  GetRoleMappingResult,
  RemoveRoleMappingMemberPayload,
  RoleMappingMemberAddedAuditPayload,
  RoleMappingUpdatedAuditPayload,
  UpdateRoleMappingPayload,
  roleMappingBindsControlled,
} from './mappings.js';

const ULID = '01JF3Z8Q4M7N2P5R6S9T0V1W2X';

describe('createRoleMapping payload (S03 design §4.5)', () => {
  const base = { key: 'finance-approvers', name: 'Finance approvers', purpose: 'APPROVAL' };

  it('takes a lowercase key, a name, a purpose and catalog permissions', () => {
    expect(CreateRoleMappingPayload.safeParse(base).success).toBe(true);
    expect(
      CreateRoleMappingPayload.safeParse({
        ...base,
        description: 'Approve spend above 10k',
        requiredPermissions: ['approval.decide', 'execution.read'],
      }).success,
    ).toBe(true);
  });

  it('refuses the key case variant Finance-Approvers and other malformed values', () => {
    for (const bad of [
      { ...base, key: 'Finance-Approvers' },
      { ...base, key: 'f' },
      { ...base, key: '-finance' },
      { ...base, key: `f${'x'.repeat(64)}` },
      { ...base, name: '' },
      { ...base, name: 'x'.repeat(81) },
      { ...base, description: 'x'.repeat(501) },
      { ...base, purpose: 'REVIEW' },
      { ...base, requiredPermissions: ['approval.approve'] },
      { ...base, tenantId: `tnt_${ULID}` },
    ]) {
      expect(CreateRoleMappingPayload.safeParse(bad).success).toBe(false);
    }
  });

  it('defaults required permissions per purpose (S03-DR-037)', () => {
    expect(DEFAULT_REQUIRED_PERMISSIONS).toEqual({
      APPROVAL: ['approval.decide'],
      TASK: [],
      BOTH: ['approval.decide'],
    });
  });
});

describe('updateRoleMapping and archiveRoleMapping payloads', () => {
  it('name the mapping by key and change only what they carry', () => {
    expect(UpdateRoleMappingPayload.safeParse({ key: 'finance-approvers' }).success).toBe(true);
    expect(
      UpdateRoleMappingPayload.safeParse({ key: 'finance-approvers', purpose: 'TASK' }).success,
    ).toBe(true);
    expect(
      UpdateRoleMappingPayload.safeParse({ key: 'Finance-Approvers', name: 'x' }).success,
    ).toBe(false);
    expect(ArchiveRoleMappingPayload.safeParse({ key: 'finance-approvers' }).success).toBe(true);
    expect(ArchiveRoleMappingPayload.safeParse({ key: 'FINANCE-APPROVERS' }).success).toBe(false);
  });
});

describe('mapping member payloads', () => {
  const base = { mappingKey: 'finance-approvers', principal: { type: 'GROUP', id: 'grp-finance' } };

  it('add a user or group with a decision grant and a validity', () => {
    expect(AddRoleMappingMemberPayload.safeParse(base).success).toBe(true);
    expect(
      AddRoleMappingMemberPayload.safeParse({
        ...base,
        memberDecisionGrant: true,
        validFrom: '2026-12-11T00:00:00.000Z',
        validUntil: '2027-01-11T00:00:00.000Z',
      }).success,
    ).toBe(true);
    for (const bad of [
      { ...base, mappingKey: 'Finance-Approvers' },
      { ...base, principal: { type: 'APP', id: 'x' } },
      { ...base, scope: { kind: 'TENANT' } },
      { ...base, validUntil: '2027-01-11' },
    ]) {
      expect(AddRoleMappingMemberPayload.safeParse(bad).success).toBe(false);
    }
  });

  it('remove a member by ID with a reason of 1–500 characters', () => {
    const remove = { roleMemberId: `rmb_${ULID}`, reason: 'Left finance' };
    expect(RemoveRoleMappingMemberPayload.safeParse(remove).success).toBe(true);
    expect(RemoveRoleMappingMemberPayload.safeParse({ ...remove, reason: '' }).success).toBe(false);
    expect(
      RemoveRoleMappingMemberPayload.safeParse({ ...remove, roleMemberId: `rmp_${ULID}` }).success,
    ).toBe(false);
  });
});

describe('mapping views and audit payloads', () => {
  const view = {
    id: `rmp_${ULID}`,
    key: 'finance-approvers',
    name: 'Finance approvers',
    description: '',
    purpose: 'APPROVAL',
    requiredPermissions: ['approval.decide'],
    status: 'ACTIVE',
    controlled: true,
    activeMemberCount: 1,
    createdBy: 'user:557058:admin',
    createdAt: '2026-12-11T00:00:00.000Z',
    updatedAt: '2026-12-11T00:00:00.000Z',
    revision: 1,
  };

  it('show a mapping with its members', () => {
    expect(
      GetRoleMappingResult.safeParse({
        ...view,
        members: [
          {
            id: `rmb_${ULID}`,
            principal: { type: 'GROUP', id: 'grp-finance' },
            displayName: 'Finance',
            memberDecisionGrant: true,
            validFrom: '2026-12-11T00:00:00.000Z',
            status: 'ACTIVE',
            effective: true,
            grantedBy: 'user:557058:admin',
            grantedAt: '2026-12-11T00:00:00.000Z',
            revision: 1,
          },
        ],
        membersTruncated: false,
      }).success,
    ).toBe(true);
    expect(GetRoleMappingParams.safeParse({ mappingKey: 'Finance-Approvers' }).success).toBe(false);
  });

  it('audit what an update changed and every member’s self-grant flag', () => {
    expect(
      RoleMappingUpdatedAuditPayload.safeParse({
        roleMappingId: `rmp_${ULID}`,
        key: 'finance-approvers',
        changedFields: [],
        name: 'Finance approvers',
        purpose: 'APPROVAL',
        requiredPermissions: [],
        policyVersionId: `apv_${ULID}`,
      }).success,
    ).toBe(false);
    const added = {
      roleMemberId: `rmb_${ULID}`,
      mappingKey: 'finance-approvers',
      principal: { type: 'USER', id: '557058:admin' },
      memberDecisionGrant: false,
      validFrom: '2026-12-11T00:00:00.000Z',
      validUntil: null,
      policyVersionId: `apv_${ULID}`,
      selfGrantOfControlledMapping: true,
    };
    expect(RoleMappingMemberAddedAuditPayload.safeParse(added).success).toBe(true);
    const withoutFlag: Partial<typeof added> = { ...added };
    delete withoutFlag.selfGrantOfControlledMapping;
    expect(RoleMappingMemberAddedAuditPayload.safeParse(withoutFlag).success).toBe(false);
  });
});

describe('roleMappingBindsControlled', () => {
  it('holds for approval mappings and for any mapping requiring a controlled permission', () => {
    expect(roleMappingBindsControlled({ purpose: 'APPROVAL', requiredPermissions: [] })).toBe(true);
    expect(roleMappingBindsControlled({ purpose: 'BOTH', requiredPermissions: [] })).toBe(true);
    expect(roleMappingBindsControlled({ purpose: 'TASK', requiredPermissions: [] })).toBe(false);
    expect(
      roleMappingBindsControlled({ purpose: 'TASK', requiredPermissions: ['execution.read'] }),
    ).toBe(false);
    expect(
      roleMappingBindsControlled({ purpose: 'TASK', requiredPermissions: ['waiver.decide'] }),
    ).toBe(true);
  });
});
