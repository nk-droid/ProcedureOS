import { describe, expect, it } from 'vitest';
import {
  AssignRolePayload,
  ListRoleAssignmentsParams,
  RevokeRoleAssignmentPayload,
  RoleAssignedAuditPayload,
  RoleView,
  SearchPrincipalsParams,
  SearchPrincipalsResult,
} from './assignments.js';

const ULID = '01JF3Z8Q4M7N2P5R6S9T0V1W2X';

describe('assignRole payload (S03 design §4.5)', () => {
  const base = { roleKey: 'PROCEDURE_AUTHOR', principal: { type: 'USER', id: '557058:author' } };

  it('accepts users and groups at tenant or procedure scope with a validity', () => {
    expect(AssignRolePayload.safeParse(base).success).toBe(true);
    expect(
      AssignRolePayload.safeParse({
        roleKey: 'APPROVER',
        principal: { type: 'GROUP', id: '1f6c2d3e-aaaa-4bbb-8ccc-0123456789ab' },
        scope: { kind: 'PROCEDURE', id: `prc_${ULID}` },
        validFrom: '2026-12-11T00:00:00.000Z',
        validUntil: '2027-01-11T00:00:00.000Z',
      }).success,
    ).toBe(true);
  });

  it('rejects unknown keys, lowercase role keys, bad IDs and other scopes', () => {
    for (const bad of [
      { ...base, tenantId: `tnt_${ULID}` },
      { ...base, roleKey: 'procedure_author' },
      { ...base, principal: { type: 'USER', id: 'has space' } },
      { ...base, principal: { type: 'APP', id: 'x' } },
      { ...base, scope: { kind: 'ORG_UNIT', id: `org_${ULID}` } },
      { ...base, scope: { kind: 'PROCEDURE', id: `rol_${ULID}` } },
      { ...base, validUntil: '2026-12-11' },
    ]) {
      expect(AssignRolePayload.safeParse(bad).success).toBe(false);
    }
  });
});

describe('revokeRoleAssignment payload', () => {
  it('needs a member ID and a reason of 1–500 characters', () => {
    expect(
      RevokeRoleAssignmentPayload.safeParse({
        roleMemberId: `rmb_${ULID}`,
        reason: 'Left the team',
      }).success,
    ).toBe(true);
    for (const bad of [
      { roleMemberId: `rmb_${ULID}`, reason: '' },
      { roleMemberId: `rmb_${ULID}`, reason: 'x'.repeat(501) },
      { roleMemberId: `rol_${ULID}`, reason: 'Left the team' },
    ]) {
      expect(RevokeRoleAssignmentPayload.safeParse(bad).success).toBe(false);
    }
  });
});

describe('role and assignment views', () => {
  it('accept a template role with its grants', () => {
    expect(
      RoleView.safeParse({
        id: `rol_${ULID}`,
        key: 'ORG_ADMIN',
        name: 'Organization admin',
        description: '',
        kind: 'TEMPLATE',
        templateVersion: 1,
        status: 'ACTIVE',
        permissions: [{ key: 'tenant.admin', constraint: 'ANY' }],
        controlled: false,
        activeAssignmentCount: 1,
        revision: 1,
      }).success,
    ).toBe(true);
  });

  it('filter assignments by role or principal', () => {
    expect(
      ListRoleAssignmentsParams.safeParse({
        roleKey: 'ORG_ADMIN',
        principal: { type: 'USER', id: '557058:admin' },
        includeRevoked: true,
      }).success,
    ).toBe(true);
    expect(ListRoleAssignmentsParams.safeParse({ accountId: '557058:admin' }).success).toBe(false);
  });

  it('audit a self-grant flag with every assignment', () => {
    const payload = {
      roleMemberId: `rmb_${ULID}`,
      roleKey: 'APPROVER',
      principal: { type: 'USER', id: '557058:admin' },
      scope: { kind: 'TENANT' },
      validFrom: '2026-12-11T00:00:00.000Z',
      validUntil: null,
      policyVersionId: `apv_${ULID}`,
      selfGrantOfControlledRole: true,
    };
    expect(RoleAssignedAuditPayload.safeParse(payload).success).toBe(true);
    const withoutFlag: Partial<typeof payload> = { ...payload };
    delete withoutFlag.selfGrantOfControlledRole;
    expect(RoleAssignedAuditPayload.safeParse(withoutFlag).success).toBe(false);
  });
});

describe('searchPrincipals', () => {
  it('takes 2–64 characters without control characters', () => {
    expect(SearchPrincipalsParams.safeParse({ query: 'qu' }).success).toBe(true);
    for (const query of ['q', 'x'.repeat(65), 'line\u0000break']) {
      expect(SearchPrincipalsParams.safeParse({ query }).success).toBe(false);
    }
  });

  it('caps each list at 20 and says whether Atlassian answered', () => {
    const user = { accountId: '557058:u', source: 'DIRECTORY' };
    expect(
      SearchPrincipalsResult.safeParse({ users: [user], groups: [], atlassian: 'UNAVAILABLE' })
        .success,
    ).toBe(true);
    expect(
      SearchPrincipalsResult.safeParse({
        users: Array.from({ length: 21 }, () => user),
        groups: [],
        atlassian: 'OK',
      }).success,
    ).toBe(false);
  });
});
