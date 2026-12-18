import { IAM_EVENTS, TENANCY_EVENTS, buildEventRegistry } from '@procedureos/contracts';
import type {
  TenantResolutionRequest,
  TenantResolverKey,
  TrustedContext,
} from '@procedureos/contracts';
import { KernelOutboxWriter, UlidGenerator } from '@procedureos/kernel';
import {
  FIT_TEST,
  FixedClock,
  createTestDatabase,
  trustedContext,
} from '@procedureos/kernel/testing';
import type { TestDatabase } from '@procedureos/kernel/testing';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { TenancyTenantResolver } from '../../src/modules/tenancy/app/tenant-resolver.js';
import type { ResolutionEvent } from '../../src/modules/tenancy/app/tenant-resolver.js';

/** T03-006: tenant resolution and lazy provisioning (S03 design §5.2, S03-DR-005/010). */
const ids = new UlidGenerator();
const outbox = new KernelOutboxWriter({
  ids,
  events: buildEventRegistry([...TENANCY_EVENTS, ...IAM_EVENTS]),
});

const KEY: TenantResolverKey = {
  cloudId: 'cloud-a',
  environmentId: FIT_TEST.environmentId,
  installationId: FIT_TEST.installationId,
};

function request(overrides: Partial<TenantResolutionRequest> = {}): TenantResolutionRequest {
  const base = trustedContext();
  const context: Omit<TrustedContext, 'tenantId'> = {
    workspace: 'LIVE',
    installationId: KEY.installationId,
    cloudId: KEY.cloudId,
    environment: base.environment,
    principal: base.principal,
    surface: base.surface,
    tokens: base.tokens,
    correlationId: ids.next('cor'),
    locale: base.locale,
    timezone: base.timezone,
    receivedAt: base.receivedAt,
  };
  return { context, appId: FIT_TEST.appId, moduleType: 'jira:globalPage', ...overrides };
}

let tdb: TestDatabase;
let clock: FixedClock;
let events: ResolutionEvent[];
let resolver: TenancyTenantResolver;

const count = async (table: string) => {
  const [row] = await tdb.postgres.sql<{ n: string }>(`SELECT count(*) AS n FROM ${table}`);
  return Number(row?.n);
};

beforeAll(async () => {
  tdb = await createTestDatabase();
});

afterAll(async () => {
  await tdb.stop();
});

beforeEach(async () => {
  await tdb.reset();
  clock = new FixedClock('2026-12-11T09:00:00.000Z');
  events = [];
  resolver = new TenancyTenantResolver({
    db: tdb.db,
    ids,
    outbox,
    clock,
    appId: FIT_TEST.appId,
    environment: 'development',
    dataRegion: 'aws:us-west-2',
    onResolved: (event) => events.push(event),
  });
});

describe('first invocation', () => {
  it('provisions an active tenant with settings, templates and policy version 1', async () => {
    const tenantId = await resolver.resolve(KEY, request());
    expect(tenantId).toMatch(/^tnt_/);
    expect(events.map((e) => e.outcome)).toEqual(['PROVISIONED']);

    const [tenant] = await tdb.postgres.sql(
      `SELECT id, cloud_id, environment, status, provisioned_via, data_region,
              current_policy_version_no AS policy_no FROM public.tenants`,
    );
    expect(tenant).toEqual({
      id: tenantId,
      cloud_id: 'cloud-a',
      environment: 'development',
      status: 'ACTIVE',
      provisioned_via: 'FIRST_INVOCATION',
      data_region: 'aws:us-west-2',
      policy_no: '1',
    });
    const [installation] = await tdb.postgres.sql(
      `SELECT installation_id, installation_context, product, app_id, environment_id,
              last_seen_at IS NOT NULL AS seen FROM public.tenant_installations`,
    );
    expect(installation).toEqual({
      installation_id: KEY.installationId,
      installation_context: 'ari:cloud:platform::site/cloud-a',
      product: 'JIRA',
      app_id: FIT_TEST.appId,
      environment_id: KEY.environmentId,
      seen: true,
    });
    const [settings] = await tdb.postgres.sql(
      'SELECT demo_data_enabled FROM public.tenant_settings',
    );
    expect(settings).toEqual({ demo_data_enabled: true });
    expect(await count('public.roles')).toBe(11);

    const outboxEvents = await tdb.postgres.sql<{ event_type: string }>(
      'SELECT event_type FROM kernel.outbox_events ORDER BY id',
    );
    expect(outboxEvents.map((e) => e.event_type).sort()).toEqual([
      'AuthorizationPolicyChanged',
      'TenantInstalled',
    ]);
  });

  it('binds later requests without provisioning again', async () => {
    const first = await resolver.resolve(KEY, request());
    const again = await resolver.resolve(KEY, request());
    expect(again).toBe(first);
    expect(events.map((e) => e.outcome)).toEqual(['PROVISIONED', 'BOUND']);
    expect(await count('public.authorization_policy_versions')).toBe(1);
    expect(await count('kernel.outbox_events')).toBe(2);
  });

  it('yields one tenant under 20 concurrent first invocations (S03-AC-003)', async () => {
    const results = await Promise.all(
      Array.from({ length: 20 }, () => resolver.resolve(KEY, request())),
    );
    expect(new Set(results).size).toBe(1);
    expect(results[0]).toMatch(/^tnt_/);
    expect(await count('public.tenants')).toBe(1);
    expect(await count('public.tenant_installations')).toBe(1);
    expect(await count('public.authorization_policy_versions')).toBe(1);
    expect(await count('public.roles')).toBe(11);
    expect(events.filter((e) => e.outcome === 'PROVISIONED')).toHaveLength(1);
  });

  it('adds another product on the same site to the same tenant', async () => {
    const jira = await resolver.resolve(KEY, request());
    const confluenceKey = { ...KEY, installationId: 'ari:cloud:ecosystem::installation/conf-1' };
    const confluence = await resolver.resolve(
      confluenceKey,
      request({ moduleType: 'confluence:globalPage' }),
    );
    expect(confluence).toBe(jira);
    const products = await tdb.postgres.sql<{ product: string }>(
      'SELECT product FROM public.tenant_installations ORDER BY product',
    );
    expect(products.map((p) => p.product)).toEqual(['CONFLUENCE', 'JIRA']);
    const installed = await tdb.postgres.sql(
      `SELECT envelope -> 'data' ->> 'product' AS product FROM kernel.outbox_events
        WHERE event_type = 'TenantInstalled' ORDER BY seq`,
    );
    expect(installed).toEqual([{ product: 'JIRA' }, { product: 'CONFLUENCE' }]);
    expect(await count('public.authorization_policy_versions')).toBe(1);
  });
});

describe('acceptance', () => {
  it.each([
    ['another app', { appId: FIT_TEST.otherAppId }],
    ['another environment', { context: { ...request().context, environment: 'production' } }],
  ] as const)('creates no tenant for %s (S03-AC-006)', async (_label, overrides) => {
    expect(await resolver.resolve(KEY, request(overrides))).toBeNull();
    expect(events.map((e) => e.outcome)).toEqual(['NOT_ACCEPTED']);
    expect(await count('public.tenants')).toBe(0);
  });

  it.each([
    ['a suspended tenant', `UPDATE public.tenants SET status = 'SUSPENDED'`],
    [
      'an uninstalled tenant',
      `UPDATE public.tenants SET status = 'UNINSTALLED', uninstalled_at = now()`,
    ],
    [
      'an uninstalled installation',
      `UPDATE public.tenant_installations SET status = 'UNINSTALLED', uninstalled_at = now(),
         uninstall_detected_by = 'LIFECYCLE_EVENT'`,
    ],
  ])('leaves requests for %s unbound', async (_label, change) => {
    await resolver.resolve(KEY, request());
    await tdb.postgres.sql(change);
    expect(await resolver.resolve(KEY, request())).toBeNull();
    expect(events.at(-1)?.outcome).toBe('REFUSED');
    expect(await count('public.tenants')).toBe(1);
  });

  it('finishes a tenant left in PROVISIONING', async () => {
    await tdb.postgres.sql(
      `SELECT * FROM tenancy.provision_tenant($1, 'cloud-a', 'development', 'aws:us-west-2', NULL,
         $2, $3, 'ari:cloud:platform::site/cloud-a', 'JIRA', $4, $5, NULL, NULL,
         'FIRST_INVOCATION')`,
      [ids.next('tnt'), ids.next('ins'), KEY.installationId, FIT_TEST.appId, KEY.environmentId],
      'pos_app',
    );
    const tenantId = await resolver.resolve(KEY, request());
    expect(events.map((e) => e.outcome)).toEqual(['PROVISIONED']);
    const [tenant] = await tdb.postgres.sql('SELECT id, status FROM public.tenants');
    expect(tenant).toEqual({ id: tenantId, status: 'ACTIVE' });
  });
});

describe('last_seen_at', () => {
  it('is written at most once per 5 minutes (S03-DR-010)', async () => {
    const lastSeen = async () => {
      const [row] = await tdb.postgres.sql<{ at: Date }>(
        'SELECT last_seen_at AS at FROM public.tenant_installations',
      );
      return row?.at.toISOString();
    };
    await resolver.resolve(KEY, request());
    expect(await lastSeen()).toBe('2026-12-11T09:00:00.000Z');
    clock.advance(4 * 60_000);
    await resolver.resolve(KEY, request());
    expect(await lastSeen()).toBe('2026-12-11T09:00:00.000Z');
    clock.advance(2 * 60_000);
    await resolver.resolve(KEY, request());
    expect(await lastSeen()).toBe('2026-12-11T09:06:00.000Z');
  });
});
