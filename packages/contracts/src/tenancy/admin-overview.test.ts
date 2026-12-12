import { describe, expect, it } from 'vitest';
import { AdminHealthOverview, PermissionGap } from './admin-overview.js';

const AT = '2026-12-12T09:00:00.000Z';
const ULID = '01JF3Z8Q4M7N2P5R6S9T0V1W2X';
const unavailable = { status: 'UNAVAILABLE', messageKey: 'pos.admin.providerUnavailable' } as const;

const overview = {
  asOf: AT,
  installation: {
    status: 'OK',
    asOf: AT,
    environment: 'development',
    products: [{ product: 'JIRA', appVersion: '1.4.0', status: 'ACTIVE' }],
    policyVersionNo: 3,
  },
  scopes: unavailable,
  integrations: unavailable,
  failedIntegrationJobs: unavailable,
  eventProcessingFailures: {
    status: 'DEGRADED',
    asOf: AT,
    messageKey: 'pos.admin.providerStale',
    last24hCount: 1,
    latest: [
      {
        deadLetterId: `dlq_${ULID}`,
        kind: 'EVENT_DELIVERY',
        eventId: `obx_${ULID}`,
        task: 'outbox.deliver',
        consumerKey: 'iam.policy-cache',
        code: 'PERMANENT:VALIDATION_FAILED',
        status: 'OPEN',
        at: AT,
      },
    ],
  },
  backgroundJobs: {
    status: 'OK',
    asOf: AT,
    jobs: { pending: 2, running: 0, failedLast24h: 1, oldestPendingAgeSeconds: 40 },
    outbox: { pending: 0, oldestPendingAgeSeconds: null },
    deadLetters: { open: 1, replaying: 0 },
  },
  permissionGaps: { status: 'UNAVAILABLE', messageKey: 'pos.admin.providerFailed' },
};

describe('AdminHealthOverview (S03 design §5.8)', () => {
  it('takes sections with data, stale data, or none and the reason', () => {
    expect(AdminHealthOverview.safeParse(overview).success).toBe(true);
  });

  it('never carries data in a section without it', () => {
    const invented = { ...unavailable, required: [] };
    expect(AdminHealthOverview.safeParse({ ...overview, scopes: invented }).success).toBe(false);
    expect(
      AdminHealthOverview.safeParse({
        ...overview,
        installation: { status: 'OK', asOf: AT },
      }).success,
    ).toBe(false);
  });

  it('says when stale data was read, and why it is stale', () => {
    const noReason = { ...overview.eventProcessingFailures, messageKey: undefined };
    expect(
      AdminHealthOverview.safeParse({ ...overview, eventProcessingFailures: noReason }).success,
    ).toBe(false);
    const noTime = { ...overview.backgroundJobs, asOf: undefined };
    expect(AdminHealthOverview.safeParse({ ...overview, backgroundJobs: noTime }).success).toBe(
      false,
    );
  });

  it('refuses free text where a message key or code belongs', () => {
    const texted = { status: 'UNAVAILABLE', messageKey: 'The integration service is down' };
    expect(AdminHealthOverview.safeParse({ ...overview, integrations: texted }).success).toBe(
      false,
    );
    const [failure] = overview.eventProcessingFailures.latest;
    const failures = {
      ...overview.eventProcessingFailures,
      latest: [{ ...failure, code: 'Connection refused by host' }],
    };
    expect(
      AdminHealthOverview.safeParse({ ...overview, eventProcessingFailures: failures }).success,
    ).toBe(false);
  });

  it('names a gap by reference with keys for its message and remedy', () => {
    const gap = {
      kind: 'MAPPING_EMPTY',
      subjectRef: 'mapping:compliance',
      severity: 'HIGH',
      messageKey: 'pos.admin.gap.mappingEmpty',
      remediationKey: 'pos.admin.gap.mappingEmpty.remedy',
    };
    expect(PermissionGap.safeParse(gap).success).toBe(true);
    expect(PermissionGap.safeParse({ ...gap, subjectRef: 'Compliance team' }).success).toBe(false);
  });
});
