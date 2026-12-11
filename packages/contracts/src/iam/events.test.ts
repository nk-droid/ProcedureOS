import { describe, expect, it } from 'vitest';
import { buildEventRegistry } from '../event-registry.js';
import type { CorrelationId, PrefixedId, TenantId } from '../ids.js';
import { formatInstant } from '../time.js';
import { AuthorizationPolicyChanged, IAM_EVENTS, RoleAssignmentChanged } from './events.js';
import { POLICY_CHANGE_CAUSES } from './policy.js';

const ULID = '01JF3Z8Q4M7N2P5R6S9T0V1W2X';
const TENANT = `tnt_${ULID}` as TenantId;

const envelope = {
  eventId: `obx_${ULID}` as PrefixedId<'obx'>,
  tenantId: TENANT,
  aggregate: { type: 'tenant', id: TENANT, revision: 0 },
  occurredAt: formatInstant(new Date('2026-12-11T09:30:00.000Z')),
  correlationId: `cor_${ULID}` as CorrelationId,
  causationId: null,
  dataOrigin: 'LIVE' as const,
};

describe('iam events', () => {
  it('are the catalogued S03 IAM events', () => {
    expect([...buildEventRegistry(IAM_EVENTS).keys()]).toEqual([
      'AuthorizationPolicyChanged@1',
      'RoleAssignmentChanged@1',
    ]);
  });

  it('carry the version and cause of a policy change', () => {
    for (const cause of POLICY_CHANGE_CAUSES) {
      expect(() =>
        AuthorizationPolicyChanged.build({
          ...envelope,
          data: { policyVersionId: `apv_${ULID}`, versionNo: 1, cause },
        }),
      ).not.toThrow();
    }
  });

  it('reject a version number below 1 or an unknown cause', () => {
    for (const data of [
      { policyVersionId: `apv_${ULID}`, versionNo: 0, cause: 'ROLE_CHANGED' },
      { policyVersionId: `apv_${ULID}`, versionNo: 2, cause: 'SOMETHING_ELSE' },
      { policyVersionId: `rol_${ULID}`, versionNo: 2, cause: 'ROLE_CHANGED' },
    ]) {
      expect(() =>
        AuthorizationPolicyChanged.build({ ...envelope, data: data as never }),
      ).toThrow();
    }
  });
});

describe('RoleAssignmentChanged', () => {
  const data = {
    targetKind: 'ROLE',
    targetKey: 'PROCEDURE_AUTHOR',
    roleMemberId: `rmb_${ULID}`,
    principal: { type: 'USER', id: '557058:author' },
    change: 'GRANTED',
    policyVersionId: `apv_${ULID}`,
  } as const;

  it('names the target, member, principal, change and the policy version holding it', () => {
    expect(() => RoleAssignmentChanged.build({ ...envelope, data })).not.toThrow();
    expect(() =>
      RoleAssignmentChanged.build({
        ...envelope,
        data: { ...data, targetKind: 'ROLE_MAPPING', targetKey: 'finance-approvers' },
      }),
    ).not.toThrow();
  });

  it('rejects unknown changes, principal types and display names', () => {
    for (const bad of [
      { ...data, change: 'DELETED' },
      { ...data, principal: { type: 'APP', id: 'x' } },
      { ...data, principal: { ...data.principal, displayName: 'Someone' } },
      { ...data, roleMemberId: `rol_${ULID}` },
    ]) {
      expect(() => RoleAssignmentChanged.build({ ...envelope, data: bad as never })).toThrow();
    }
  });
});
