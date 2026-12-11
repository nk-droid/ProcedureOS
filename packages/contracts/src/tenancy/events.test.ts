import { describe, expect, it } from 'vitest';
import { buildEventRegistry } from '../event-registry.js';
import type { CorrelationId, PrefixedId, TenantId } from '../ids.js';
import { formatInstant } from '../time.js';
import type { TenantSettingsField } from './events.js';
import {
  TENANCY_EVENTS,
  TenantInstalled,
  TenantSettingsChanged,
  TenantStatusChanged,
  TenantUninstalled,
  TenantUpgraded,
} from './events.js';
import {
  LifecycleInstalledPayload,
  LifecycleUninstalledPayload,
  LifecycleUpgradedPayload,
} from './lifecycle.js';

const ULID = '01JF3Z8Q4M7N2P5R6S9T0V1W2X';
const TENANT = `tnt_${ULID}` as TenantId;
const INSTALLATION = `ins_${ULID}`;

const envelope = {
  eventId: `obx_${ULID}` as PrefixedId<'obx'>,
  tenantId: TENANT,
  aggregate: { type: 'tenant', id: TENANT, revision: 1 },
  occurredAt: formatInstant(new Date('2026-12-11T09:30:00.000Z')),
  correlationId: `cor_${ULID}` as CorrelationId,
  causationId: null,
  dataOrigin: 'LIVE' as const,
};

describe('tenancy events', () => {
  it('are the catalogued S03 events', () => {
    const registry = buildEventRegistry(TENANCY_EVENTS);
    expect([...registry.keys()].sort()).toEqual([
      'TenantInstalled@1',
      'TenantSettingsChanged@1',
      'TenantStatusChanged@1',
      'TenantUninstalled@1',
      'TenantUpgraded@1',
    ]);
  });

  it('build with the design field lists', () => {
    expect(() =>
      TenantInstalled.build({
        ...envelope,
        data: {
          installationId: INSTALLATION,
          cloudId: 'a436116f-02ce-4520-8fbb-7301462a1674',
          environment: 'development',
          product: 'JIRA',
          appVersion: '2.1.0',
          provisionedVia: 'FIRST_INVOCATION',
          reinstall: false,
        },
      }),
    ).not.toThrow();
    expect(() =>
      TenantUpgraded.build({
        ...envelope,
        data: { installationId: INSTALLATION, appVersion: '3.0.0', previousAppVersion: '2.1.0' },
      }),
    ).not.toThrow();
    expect(() =>
      TenantUninstalled.build({
        ...envelope,
        data: {
          installationId: INSTALLATION,
          tenantStatus: 'UNINSTALLED',
          detectedBy: 'LIFECYCLE_EVENT',
        },
      }),
    ).not.toThrow();
    expect(() =>
      TenantStatusChanged.build({
        ...envelope,
        data: { from: 'ACTIVE', to: 'SUSPENDED', reasonKey: 'pos.tenant.suspended' },
      }),
    ).not.toThrow();
  });

  it('carries changed field names, never setting values', () => {
    const changed = {
      changedFields: ['timezone', 'orgName'] satisfies TenantSettingsField[],
      revision: 4,
    };
    expect(() => TenantSettingsChanged.build({ ...envelope, data: changed })).not.toThrow();
    expect(() =>
      TenantSettingsChanged.build({
        ...envelope,
        data: { ...changed, timezone: 'Asia/Kolkata' } as never,
      }),
    ).toThrow();
    expect(() =>
      TenantSettingsChanged.build({
        ...envelope,
        data: { changedFields: ['secretField'], revision: 4 } as never,
      }),
    ).toThrow();
  });
});

describe('lifecycle payloads [VERIFY: SPK-01]', () => {
  it('take version metadata and never installation identity', () => {
    expect(
      LifecycleInstalledPayload.safeParse({
        eventId: 'evt-1',
        appVersion: '2.1.0',
        installerAccountId: '557058:f58131cb-b67d-43c7-b30d-6b58d40bd077',
      }).success,
    ).toBe(true);
    expect(
      LifecycleInstalledPayload.safeParse({ appVersion: '2.1.0', installationId: 'forged' })
        .success,
    ).toBe(false);
    expect(LifecycleUpgradedPayload.safeParse({ appVersion: '2.2.0-beta.1' }).success).toBe(true);
    expect(LifecycleUpgradedPayload.safeParse({ appVersion: 'latest' }).success).toBe(false);
    expect(LifecycleUninstalledPayload.safeParse({}).success).toBe(true);
    expect(LifecycleUninstalledPayload.safeParse({ cloudId: 'x' }).success).toBe(false);
  });
});
