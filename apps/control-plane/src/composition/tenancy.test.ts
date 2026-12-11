import type { TenantId } from '@procedureos/contracts';
import { FIT_TEST, FixedClock } from '@procedureos/kernel/testing';
import { Registry } from 'prom-client';
import { describe, expect, it } from 'vitest';
import { CompositionError } from './ports.js';
import { composeTenantResolver, tenancyTelemetry } from './tenancy.js';

const TENANT = 'tnt_01JF0000000000000000000009' as TenantId;

function setup() {
  const metrics = new Registry();
  const lines: { level: string; fields: object; event: string }[] = [];
  const logger = {
    info: (fields: object, event: string) => lines.push({ level: 'info', fields, event }),
    warn: (fields: object, event: string) => lines.push({ level: 'warn', fields, event }),
  };
  return { metrics, lines, telemetry: tenancyTelemetry(metrics, logger, 'production') };
}

const valuesOf = async (metrics: Registry, name: string) =>
  (await metrics.getSingleMetric(name)?.get())?.values ?? [];

const linesOf = async (metrics: Registry, prefix: string) =>
  (await metrics.metrics()).split('\n').filter((line) => line.startsWith(prefix));

describe('tenancyTelemetry (S03 design §8)', () => {
  it('times resolutions by cache hit or miss', async () => {
    const { metrics, telemetry } = setup();
    telemetry.onResolution({ cache: 'hit', durationMs: 0.4 });
    telemetry.onResolution({ cache: 'miss', durationMs: 25 });
    expect(await linesOf(metrics, 'pos_tenant_resolution_duration_seconds_count')).toEqual([
      'pos_tenant_resolution_duration_seconds_count{cache="hit"} 1',
      'pos_tenant_resolution_duration_seconds_count{cache="miss"} 1',
    ]);
  });

  it('counts and logs provisioning, logs refusals, and flags foreign installations', async () => {
    const { metrics, lines, telemetry } = setup();
    telemetry.onResolverEvent({ outcome: 'BOUND', durationMs: 1, tenantId: TENANT });
    telemetry.onResolverEvent({ outcome: 'PROVISIONED', durationMs: 9, tenantId: TENANT });
    telemetry.onResolverEvent({ outcome: 'REFUSED', durationMs: 2, tenantId: TENANT });
    telemetry.onResolverEvent({ outcome: 'NOT_ACCEPTED', durationMs: 0 });
    expect(await valuesOf(metrics, 'pos_tenant_provisioned_total')).toEqual([
      { value: 1, labels: { via: 'FIRST_INVOCATION', environment: 'production' } },
    ]);
    expect(lines.map((l) => [l.level, l.event])).toEqual([
      ['info', 'tenancy.provisioned'],
      ['info', 'tenancy.resolution_refused'],
      ['warn', 'security.tenancy_installation_not_accepted'],
    ]);
  });

  it('counts ignored client identity fields by name (S03-DR-003)', async () => {
    const { metrics, telemetry } = setup();
    telemetry.onIdentityFieldsIgnored(['tenantId', 'accountId']);
    telemetry.onIdentityFieldsIgnored(['tenantId']);
    expect(await linesOf(metrics, 'pos_security_client_identity_field_ignored_total{')).toEqual([
      'pos_security_client_identity_field_ignored_total{field="tenantId"} 2',
      'pos_security_client_identity_field_ignored_total{field="accountId"} 1',
    ]);
  });
});

describe('composeTenantResolver', () => {
  const deps = {
    db: { withProvisioningTx: () => Promise.reject(new Error('no database in this test')) },
    clock: new FixedClock('2026-12-11T09:00:00.000Z'),
    appId: FIT_TEST.appId,
    environment: 'development' as const,
    onResolverEvent: () => undefined,
  };

  it('defaults the data region only for local deployments', () => {
    expect(() =>
      composeTenantResolver({ ...deps, posEnv: 'local', dataRegion: undefined }),
    ).not.toThrow();
    expect(() => composeTenantResolver({ ...deps, posEnv: 'dev', dataRegion: undefined })).toThrow(
      CompositionError,
    );
    expect(() =>
      composeTenantResolver({ ...deps, posEnv: 'prod', dataRegion: 'aws:us-west-2' }),
    ).not.toThrow();
  });
});
