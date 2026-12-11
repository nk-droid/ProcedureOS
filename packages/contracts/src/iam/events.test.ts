import { describe, expect, it } from 'vitest';
import { buildEventRegistry } from '../event-registry.js';
import type { CorrelationId, PrefixedId, TenantId } from '../ids.js';
import { formatInstant } from '../time.js';
import { AuthorizationPolicyChanged, IAM_EVENTS } from './events.js';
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
    expect([...buildEventRegistry(IAM_EVENTS).keys()]).toEqual(['AuthorizationPolicyChanged@1']);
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
