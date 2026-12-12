import type {
  GetRoleMappingResult,
  Instant,
  PreviewRoleMappingResult,
  RoleMappingMemberView,
  RoleMappingView,
} from '@procedureos/contracts';

/** Role-mapping fixtures for the admin tests, valid against the S03 contracts. */

const ULID = '01JMAP00000000000000000000';
export const AT = '2026-12-01T09:00:00.000Z' as Instant;

export function mappingView(
  overrides: Partial<RoleMappingView> & Pick<RoleMappingView, 'key' | 'name'>,
): RoleMappingView {
  return {
    id: `rmp_${ULID}`,
    description: '',
    purpose: 'APPROVAL',
    requiredPermissions: ['approval.decide'],
    status: 'ACTIVE',
    controlled: true,
    activeMemberCount: 0,
    createdBy: 'user:557058:ada',
    createdAt: AT,
    updatedAt: AT,
    revision: 3,
    ...overrides,
  };
}

export const FINANCE = mappingView({
  key: 'finance-approvers',
  name: 'Finance approvers',
  description: 'Approve supplier changes',
  activeMemberCount: 2,
});

export const LINE_LEADS = mappingView({
  id: `rmp_${'01JMAP1'.padEnd(26, '0')}`,
  key: 'line-leads',
  name: 'Line leads',
  purpose: 'TASK',
  requiredPermissions: [],
  controlled: false,
});

export const OLD_AUDITORS = mappingView({
  id: `rmp_${'01JMAP2'.padEnd(26, '0')}`,
  key: 'old-auditors',
  name: 'Old auditors',
  status: 'ARCHIVED',
});

export function member(
  overrides: Partial<RoleMappingMemberView> & Pick<RoleMappingMemberView, 'principal'>,
): RoleMappingMemberView {
  return {
    id: `rmb_${ULID}`,
    memberDecisionGrant: false,
    validFrom: AT,
    status: 'ACTIVE',
    effective: true,
    grantedBy: 'user:557058:ada',
    grantedAt: AT,
    revision: 1,
    ...overrides,
  };
}

export const GRACE_MEMBER = member({
  principal: { type: 'USER', id: '557058:grace' },
  displayName: 'Grace Hopper',
  revision: 2,
});

export const REVIEWERS_MEMBER = member({
  id: `rmb_${'01JMEM1'.padEnd(26, '0')}`,
  principal: { type: 'GROUP', id: 'grp-reviewers' },
  displayName: 'Reviewers',
  memberDecisionGrant: true,
});

export function detailOf(
  mapping: RoleMappingView,
  members: readonly RoleMappingMemberView[] = [GRACE_MEMBER, REVIEWERS_MEMBER],
): GetRoleMappingResult {
  return { ...mapping, members: [...members], membersTruncated: false };
}

export function previewOf(overrides: Partial<PreviewRoleMappingResult>): PreviewRoleMappingResult {
  return {
    mappingKey: FINANCE.key,
    mappingId: FINANCE.id,
    status: 'RESOLVED',
    policyVersionId: `apv_${ULID}`,
    resolvedAt: AT,
    requiredPermissions: ['approval.decide'],
    users: [],
    groups: [],
    ...overrides,
  };
}

export const CHANGE_RESULT = { roleMappingId: FINANCE.id, policyVersionId: `apv_${ULID}` };
