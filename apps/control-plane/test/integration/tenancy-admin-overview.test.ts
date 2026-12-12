import type { Instant, OverviewSectionData, TenantId } from '@procedureos/contracts';
import { createTestDatabase } from '@procedureos/kernel/testing';
import type { TestDatabase } from '@procedureos/kernel/testing';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { ProviderFailure } from '../../src/modules/tenancy/index.js';
import { startAdministrationApi } from './support/administration-api.js';
import type { AdministrationApi, ApiResponse, Caller } from './support/administration-api.js';

/**
 * T03-024: `getInstallationDetails` and `getAdminHealthOverview` over HTTP as `main-api.ts`
 * composes them (ADM-007; S03-DR-070; S03 design §4.6, §5.8). `plain` has the providers this
 * release has: S03's installation and the kernel's IF-47 reads; S15 IF-53 and the T03-025
 * permission gaps are not served, so their sections are UNAVAILABLE. `stubbed` adds stand-ins for
 * S15 and T03-025 whose behaviour each test sets, for S03-AC-030: what they report appears, and a
 * provider that fails or is late leaves its section UNAVAILABLE (or DEGRADED with its value from
 * the last 10 minutes) while the others render. Every test takes fresh tenants.
 */
const NOW = '2026-12-12T09:00:00.000Z';
const ADMIN = '557058:overview-admin-0001';
const MEMBER = '557058:overview-member-0002';
const INTEGRATOR = '557058:overview-integrator-0003';
const ULID_TAIL = '0'.repeat(25);

type S15Mode = 'REPORTS' | 'DOWN' | 'HANGS';
let s15: S15Mode = 'REPORTS';
const failures: ProviderFailure[] = [];

const FAILED_JOB: OverviewSectionData<'failedIntegrationJobs'> = {
  last7dCount: 1,
  latest: [
    {
      jobId: `ijb_0${ULID_TAIL}`,
      adapter: 'adapter:jira',
      code: 'SOURCE_UNAVAILABLE',
      status: 'FAILED_RETRYABLE',
      at: '2026-12-12T08:00:00.000Z' as Instant,
    },
  ],
};

/** The S15 stand-in, as each test sets it. */
function s15Answer<T>(value: T): Promise<T> {
  switch (s15) {
    case 'REPORTS':
      return Promise.resolve(value);
    case 'DOWN':
      return Promise.reject(new Error('S15 is down'));
    case 'HANGS':
      return new Promise(() => undefined);
  }
}

let tdb: TestDatabase;
let plain: AdministrationApi;
let stubbed: AdministrationApi;

beforeAll(async () => {
  tdb = await createTestDatabase();
  plain = await startAdministrationApi(tdb, { now: NOW });
  stubbed = await startAdministrationApi(tdb, {
    now: NOW,
    adminOverview: {
      providers: {
        failedIntegrationJobs: () => s15Answer(FAILED_JOB),
        integrations: () =>
          s15Answer({
            adapters: [{ key: 'adapter:jira', health: 'DEGRADED', dataOrigin: 'LIVE' }],
          }),
        // T03-025 stand-in: mapping `compliance` has no members (S03-AC-030).
        permissionGaps: () =>
          Promise.resolve({
            gaps: [
              {
                kind: 'MAPPING_EMPTY',
                subjectRef: 'mapping:compliance',
                severity: 'HIGH',
                messageKey: 'pos.admin.gap.mappingEmpty',
                remediationKey: 'pos.admin.gap.mappingEmpty.remedy',
              },
            ],
          }),
      },
      onProviderFailed: (failure) => failures.push(failure),
    },
  });
});

afterAll(async () => {
  await stubbed.stop();
  await plain.stop();
  await tdb.stop();
});

type Site = { readonly admin: Caller; readonly member: Caller; readonly tenant: TenantId };

/** A fresh site whose administrator claimed its tenant; the policy cache then sees the grant. */
async function claimedSite(api: AdministrationApi): Promise<Site> {
  const site = api.site();
  for (const account of [ADMIN, MEMBER, INTEGRATOR]) site.accounts.set(account, 'Someone');
  site.admins.add(ADMIN);
  const admin: Caller = { site, accountId: ADMIN, userToken: true };
  const claim = await api.command(admin, 'claimTenantAdministration', {});
  if (!claim.body.ok) throw new Error(`the bootstrap claim failed: ${JSON.stringify(claim.body)}`);
  api.expirePolicyCache();
  return {
    admin,
    member: { site, accountId: MEMBER, userToken: true },
    tenant: await api.tenantOf(site),
  };
}

const sql = <T extends Record<string, unknown>>(text: string, params: readonly unknown[] = []) =>
  tdb.postgres.sql<T>(text, params);

const resultOf = (response: ApiResponse) => {
  expect(response.status).toBe(200);
  return response.body.result ?? {};
};

/** A dead-letter item of `kind`, failed `hoursAgo` before NOW. */
async function deadLetter(
  api: AdministrationApi,
  tenantId: TenantId,
  kind: 'JOB' | 'EVENT_DELIVERY' | 'OUTBOX_FANOUT' | 'INBOUND_EVENT',
  hoursAgo: number,
  status: 'OPEN' | 'RESOLVED' = 'OPEN',
): Promise<{ id: string; eventId: string | null }> {
  const id = api.ids.next('dlq');
  const outbox = kind === 'EVENT_DELIVERY' || kind === 'OUTBOX_FANOUT' ? api.ids.next('obx') : null;
  const inbound = kind === 'INBOUND_EVENT' ? api.ids.next('ibe') : null;
  const failedAt = new Date(Date.parse(NOW) - hoursAgo * 3_600_000).toISOString();
  await sql(
    `INSERT INTO kernel.dead_letter_items
       (id, tenant_id, source_kind, task, consumer_key, job_key, outbox_event_id,
        inbound_event_id, original_payload, attempts, first_failed_at, last_failed_at,
        last_error_code, last_error_class, error_fingerprint, status, resolved_by, resolved_at,
        correlation_id, created_at, updated_at)
     VALUES ($1, $2, $3, $4, $5, 'probe-job', $6, $7, '{"secret":"payload"}', 3, $8, $8,
             'PERMANENT:VALIDATION_FAILED', 'PERMANENT', $9, $10, $11, $12, $13, $8, $8)`,
    [
      id,
      tenantId,
      kind,
      kind === 'OUTBOX_FANOUT' ? 'outbox.publish' : 'overview.probe',
      kind === 'EVENT_DELIVERY' ? 'iam.policy-cache' : null,
      outbox,
      inbound,
      failedAt,
      `sha256:${'0'.repeat(64)}`,
      status,
      status === 'RESOLVED' ? 'ops:seed' : null,
      status === 'RESOLVED' ? NOW : null,
      api.ids.next('cor'),
    ],
  );
  return { id, eventId: outbox ?? inbound };
}

describe('getInstallationDetails (S03 design §4.6)', () => {
  it("gives an administrator the tenant's identity, site, region and installations", async () => {
    const { admin, tenant } = await claimedSite(plain);
    await sql(`UPDATE public.tenants SET site_url = 'https://acme.atlassian.net' WHERE id = $1`, [
      tenant,
    ]);
    const [tenantRow] = await sql<{ cloud_id: string; version: string }>(
      'SELECT cloud_id, current_policy_version_no::text AS version FROM public.tenants WHERE id = $1',
      [tenant],
    );
    const details = resultOf(await plain.query(admin, 'getInstallationDetails', {}));
    const [installation] = await sql<{
      id: string;
      app_version: string | null;
      installed_at: Date | null;
      last_seen_at: Date | null;
    }>(
      `SELECT id, app_version, installed_at, last_seen_at FROM public.tenant_installations
        WHERE tenant_id = $1`,
      [tenant],
    );
    // Provisioned by its first request: no lifecycle event yet, so no install time or version.
    expect(installation).toMatchObject({ app_version: null, installed_at: null });
    const seen = installation?.last_seen_at ?? null;
    expect(details).toEqual({
      tenantId: tenant,
      environment: 'development',
      cloudId: tenantRow?.cloud_id,
      siteUrl: 'https://acme.atlassian.net',
      installations: [
        {
          installationId: installation?.id,
          product: 'JIRA',
          status: 'ACTIVE',
          ...(seen === null ? {} : { lastSeenAt: seen.toISOString() }),
        },
      ],
      dataRegion: 'aws:us-west-2',
      policyVersionNo: Number(tenantRow?.version),
    });
  });

  it('leaves out a stored site URL the contract does not admit, rather than failing', async () => {
    const { admin, tenant } = await claimedSite(plain);
    await sql(`UPDATE public.tenants SET site_url = 'https://jira.example.com' WHERE id = $1`, [
      tenant,
    ]);
    const details = resultOf(await plain.query(admin, 'getInstallationDetails', {}));
    expect(details).not.toHaveProperty('siteUrl');
    expect(details['tenantId']).toBe(tenant);
  });

  it('is for integrations.manage holders: an integration admin yes, a member no', async () => {
    const { admin, member } = await claimedSite(plain);
    const refused = await plain.query(member, 'getInstallationDetails', {});
    expect([refused.status, refused.body.error?.code]).toEqual([403, 'FORBIDDEN']);

    const granted = await plain.command(admin, 'assignRole', {
      roleKey: 'INTEGRATION_ADMIN',
      principal: { type: 'USER', id: INTEGRATOR },
    });
    expect(granted.body.ok).toBe(true);
    plain.expirePolicyCache();
    const integrator: Caller = { ...member, accountId: INTEGRATOR };
    expect((await plain.query(integrator, 'getInstallationDetails', {})).status).toBe(200);
    expect((await plain.query(integrator, 'getAdminHealthOverview', {})).status).toBe(200);
    const overview = await plain.query(member, 'getAdminHealthOverview', {});
    expect([overview.status, overview.body.error?.code]).toEqual([403, 'FORBIDDEN']);
  });
});

describe('getAdminHealthOverview with the providers this release has (T03-024)', () => {
  it('serves installation and IF-47 sections, and says IF-53 and gaps are not connected', async () => {
    const { admin, tenant } = await claimedSite(plain);
    const delivery = await deadLetter(plain, tenant, 'EVENT_DELIVERY', 1);
    const inbound = await deadLetter(plain, tenant, 'INBOUND_EVENT', 2, 'RESOLVED');
    await deadLetter(plain, tenant, 'OUTBOX_FANOUT', 30);
    await deadLetter(plain, tenant, 'JOB', 1);

    const asOf = plain.clock.now();
    const overview = resultOf(await plain.query(admin, 'getAdminHealthOverview', {}));
    const [version] = await sql<{ n: string }>(
      'SELECT current_policy_version_no::text AS n FROM public.tenants WHERE id = $1',
      [tenant],
    );
    expect(overview['asOf']).toBe(asOf);
    expect(overview['installation']).toEqual({
      status: 'OK',
      asOf,
      environment: 'development',
      products: [{ product: 'JIRA', status: 'ACTIVE' }],
      policyVersionNo: Number(version?.n),
    });
    // Delivery and inbound failures of the last 24 hours, newest first; not the job, not the
    // fan-out of 30 hours ago. Resolved since or not, they failed.
    expect(overview['eventProcessingFailures']).toEqual({
      status: 'OK',
      asOf,
      last24hCount: 2,
      latest: [
        {
          deadLetterId: delivery.id,
          kind: 'EVENT_DELIVERY',
          eventId: delivery.eventId,
          task: 'overview.probe',
          consumerKey: 'iam.policy-cache',
          code: 'PERMANENT:VALIDATION_FAILED',
          status: 'OPEN',
          at: '2026-12-12T08:00:00.000Z' as Instant,
        },
        {
          deadLetterId: inbound.id,
          kind: 'INBOUND_EVENT',
          eventId: inbound.eventId,
          task: 'overview.probe',
          code: 'PERMANENT:VALIDATION_FAILED',
          status: 'RESOLVED',
          at: '2026-12-12T07:00:00.000Z',
        },
      ],
    });
    expect(overview['backgroundJobs']).toMatchObject({
      status: 'OK',
      asOf,
      jobs: { failedLast24h: 3 },
      deadLetters: { open: 3, replaying: 0 },
    });
    for (const section of ['scopes', 'integrations', 'failedIntegrationJobs', 'permissionGaps']) {
      expect(overview[section]).toEqual({
        status: 'UNAVAILABLE',
        messageKey: 'pos.admin.providerUnavailable',
      });
    }
    // IDs, counts, codes and message keys only: no payload, no names.
    const text = JSON.stringify(overview);
    expect(text).not.toContain('secret');
    expect(text).not.toContain('Someone');
  });

  it("never shows another tenant's failures, installations or jobs", async () => {
    const mine = await claimedSite(plain);
    const theirs = await claimedSite(plain);
    for (let i = 0; i < 3; i += 1) await deadLetter(plain, theirs.tenant, 'EVENT_DELIVERY', 1);
    await deadLetter(plain, mine.tenant, 'INBOUND_EVENT', 1);

    const overview = resultOf(await plain.query(mine.admin, 'getAdminHealthOverview', {}));
    expect(overview['eventProcessingFailures']).toMatchObject({ last24hCount: 1 });
    expect(overview['backgroundJobs']).toMatchObject({ deadLetters: { open: 1 } });
    const details = resultOf(await plain.query(mine.admin, 'getInstallationDetails', {}));
    expect(details['tenantId']).toBe(mine.tenant);
    const [theirInstallation] = await sql<{ id: string }>(
      'SELECT id FROM public.tenant_installations WHERE tenant_id = $1',
      [theirs.tenant],
    );
    expect(JSON.stringify({ overview, details })).not.toContain(String(theirInstallation?.id));
    expect(JSON.stringify(overview)).not.toContain(theirs.tenant);
    expect(
      resultOf(await plain.query(theirs.admin, 'getAdminHealthOverview', {}))[
        'eventProcessingFailures'
      ],
    ).toMatchObject({ last24hCount: 3 });
  });
});

describe('S03-AC-030 with S15 and T03-025 stand-ins', () => {
  it('shows the failed integration job and the empty mapping when both providers report', async () => {
    s15 = 'REPORTS';
    const { admin } = await claimedSite(stubbed);
    const asOf = stubbed.clock.now();
    const overview = resultOf(await stubbed.query(admin, 'getAdminHealthOverview', {}));
    expect(overview['failedIntegrationJobs']).toEqual({ status: 'OK', asOf, ...FAILED_JOB });
    expect(overview['permissionGaps']).toMatchObject({
      status: 'OK',
      gaps: [{ kind: 'MAPPING_EMPTY', subjectRef: 'mapping:compliance' }],
    });
  });

  it('renders the other sections when S15 is down, its own UNAVAILABLE', async () => {
    const { admin, tenant } = await claimedSite(stubbed);
    s15 = 'DOWN';
    failures.length = 0;
    const overview = resultOf(await stubbed.query(admin, 'getAdminHealthOverview', {}));
    for (const section of ['integrations', 'failedIntegrationJobs']) {
      expect(overview[section]).toEqual({
        status: 'UNAVAILABLE',
        messageKey: 'pos.admin.providerFailed',
      });
    }
    for (const section of ['installation', 'eventProcessingFailures', 'backgroundJobs']) {
      expect(overview[section]).toMatchObject({ status: 'OK' });
    }
    expect(overview['permissionGaps']).toMatchObject({ status: 'OK' });
    expect(failures.map((f) => [f.tenantId, f.section, f.reason]).sort()).toEqual([
      [tenant, 'failedIntegrationJobs', 'FAILED'],
      [tenant, 'integrations', 'FAILED'],
    ]);
  });

  it('gives up on S15 after 1.5 s, and shows its last value of the last 10 minutes as DEGRADED', async () => {
    const { admin } = await claimedSite(stubbed);
    s15 = 'REPORTS';
    const readAt = stubbed.clock.now();
    resultOf(await stubbed.query(admin, 'getAdminHealthOverview', {}));

    s15 = 'HANGS';
    stubbed.clock.advance(9 * 60_000);
    const started = performance.now();
    const late = resultOf(await stubbed.query(admin, 'getAdminHealthOverview', {}));
    const tookMs = performance.now() - started;
    expect(tookMs).toBeGreaterThanOrEqual(1_400);
    expect(tookMs).toBeLessThan(4_000);
    expect(late['failedIntegrationJobs']).toEqual({
      status: 'DEGRADED',
      asOf: readAt,
      messageKey: 'pos.admin.providerStale',
      ...FAILED_JOB,
    });
    expect(late['installation']).toMatchObject({ status: 'OK', asOf: stubbed.clock.now() });

    // Past 10 minutes the old value is not shown any more.
    s15 = 'DOWN';
    stubbed.clock.advance(2 * 60_000);
    const gone = resultOf(await stubbed.query(admin, 'getAdminHealthOverview', {}));
    expect(gone['failedIntegrationJobs']).toEqual({
      status: 'UNAVAILABLE',
      messageKey: 'pos.admin.providerFailed',
    });
  });
});
