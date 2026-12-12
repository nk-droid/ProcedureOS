import { AdminHealthOverview } from '@procedureos/contracts';
import type { Instant, OverviewSectionData, TrustedContext, Tx } from '@procedureos/contracts';
import { trustedContext } from '@procedureos/kernel/testing';
import { describe, expect, it, vi } from 'vitest';
import { AdminOverviewAggregator, LAST_GOOD_MAX_AGE_MS } from './admin-overview.js';
import type {
  AdminOverviewProviders,
  ProviderFailure,
  ProviderScope,
  SectionProvider,
} from './admin-overview.js';

const NOW = '2026-12-12T09:00:00.000Z' as Instant;
const TX = {} as Tx;
const A = trustedContext({ tenantId: 'tnt_01JF3Z8Q4M7N2P5R6S9T0V1W2A' });
const B = trustedContext({ tenantId: 'tnt_01JF3Z8Q4M7N2P5R6S9T0V1W2B' });

const at = (ms: number) => new Date(Date.parse(NOW) + ms).toISOString() as Instant;

const INSTALLATION: OverviewSectionData<'installation'> = {
  environment: 'development',
  products: [{ product: 'JIRA', appVersion: '1.0.0', status: 'ACTIVE' }],
  policyVersionNo: 2,
};

const JOBS = {
  jobs: { pending: 3, running: 1, failedLast24h: 0, oldestPendingAgeSeconds: 12 },
  outbox: { pending: 0, oldestPendingAgeSeconds: null },
  deadLetters: { open: 0, replaying: 0 },
};

type ReadTx = { ctx: TrustedContext; timeoutMs: number | undefined };

function aggregator(providers: AdminOverviewProviders, timeoutMs?: number) {
  const reads: ReadTx[] = [];
  const failures: ProviderFailure[] = [];
  const overview = new AdminOverviewAggregator({
    db: {
      withReadTx: (ctx, fn, opts) => {
        reads.push({ ctx, timeoutMs: opts?.timeoutMs });
        return fn(TX);
      },
    },
    providers,
    ...(timeoutMs === undefined ? {} : { timeoutMs }),
    onProviderFailed: (failure) => failures.push(failure),
  });
  return { overview, reads, failures };
}

const installation: SectionProvider<'installation'> = () => Promise.resolve(INSTALLATION);

describe('AdminOverviewAggregator (S03 design §5.8, S03-DR-070)', () => {
  it('marks every section without a provider UNAVAILABLE, saying none is connected', async () => {
    const { overview, reads } = aggregator({ installation });
    const result = await overview.overview(A, NOW);
    expect(AdminHealthOverview.parse(result)).toEqual(result);
    expect(result.installation).toEqual({ status: 'OK', asOf: NOW, ...INSTALLATION });
    for (const section of [
      'scopes',
      'integrations',
      'failedIntegrationJobs',
      'eventProcessingFailures',
      'backgroundJobs',
      'permissionGaps',
    ] as const) {
      expect(result[section]).toEqual({
        status: 'UNAVAILABLE',
        messageKey: 'pos.admin.providerUnavailable',
      });
    }
    // Only the provider that exists was asked, in a read transaction of its own, for 1.5 s.
    expect(reads).toEqual([{ ctx: A, timeoutMs: 1_500 }]);
  });

  it('asks each provider for the caller tenant at the overview time', async () => {
    const scopes: ProviderScope[] = [];
    const { overview } = aggregator({
      backgroundJobs: (_tx, scope) => {
        scopes.push(scope);
        return Promise.resolve(JOBS);
      },
    });
    await overview.overview(B, NOW);
    expect(scopes).toEqual([{ tenantId: B.tenantId, now: NOW }]);
  });

  it('isolates a failing provider: its section is UNAVAILABLE, the others render', async () => {
    const { overview, failures } = aggregator({
      installation,
      backgroundJobs: () => Promise.resolve(JOBS),
      failedIntegrationJobs: () => Promise.reject(new Error('S15 down')),
    });
    const result = await overview.overview(A, NOW);
    expect(result.failedIntegrationJobs).toEqual({
      status: 'UNAVAILABLE',
      messageKey: 'pos.admin.providerFailed',
    });
    expect(result.installation.status).toBe('OK');
    expect(result.backgroundJobs).toEqual({ status: 'OK', asOf: NOW, ...JOBS });
    expect(failures).toEqual([
      { tenantId: A.tenantId, section: 'failedIntegrationJobs', reason: 'FAILED', stale: false },
    ]);
  });

  it('gives up on a provider after its budget without waiting for it', async () => {
    const { overview, failures } = aggregator(
      { installation, scopes: () => new Promise(() => undefined) },
      25,
    );
    const started = performance.now();
    const result = await overview.overview(A, NOW);
    expect(performance.now() - started).toBeLessThan(1_000);
    expect(result.scopes).toEqual({
      status: 'UNAVAILABLE',
      messageKey: 'pos.admin.providerFailed',
    });
    expect(result.installation.status).toBe('OK');
    expect(failures).toMatchObject([{ section: 'scopes', reason: 'TIMEOUT' }]);
  });

  it('shows the last good value for 10 minutes as DEGRADED, as of when it was read', async () => {
    const jobs = vi.fn<SectionProvider<'backgroundJobs'>>().mockResolvedValueOnce(JOBS);
    jobs.mockRejectedValue(new Error('IF-47 down'));
    const { overview, failures } = aggregator({ backgroundJobs: jobs });
    expect((await overview.overview(A, NOW)).backgroundJobs.status).toBe('OK');

    const stale = await overview.overview(A, at(LAST_GOOD_MAX_AGE_MS));
    expect(stale.backgroundJobs).toEqual({
      status: 'DEGRADED',
      asOf: NOW,
      messageKey: 'pos.admin.providerStale',
      ...JOBS,
    });
    expect(failures.at(-1)).toMatchObject({ section: 'backgroundJobs', stale: true });

    const gone = await overview.overview(A, at(LAST_GOOD_MAX_AGE_MS + 1));
    expect(gone.backgroundJobs).toEqual({
      status: 'UNAVAILABLE',
      messageKey: 'pos.admin.providerFailed',
    });
  });

  it("never shows one tenant's last good value to another", async () => {
    const jobs = vi.fn<SectionProvider<'backgroundJobs'>>().mockResolvedValueOnce(JOBS);
    jobs.mockRejectedValue(new Error('IF-47 down'));
    const { overview } = aggregator({ backgroundJobs: jobs });
    await overview.overview(A, NOW);
    expect((await overview.overview(B, at(1_000))).backgroundJobs.status).toBe('UNAVAILABLE');
    expect((await overview.overview(A, at(1_000))).backgroundJobs.status).toBe('DEGRADED');
  });

  it('refuses provider data outside the contract instead of passing it on', async () => {
    const texted = {
      ...INSTALLATION,
      products: [{ product: 'JIRA', status: 'Installed on Acme Jira' }],
    } as unknown as typeof INSTALLATION;
    const { overview, failures } = aggregator({ installation: () => Promise.resolve(texted) });
    const result = await overview.overview(A, NOW);
    expect(result.installation).toEqual({
      status: 'UNAVAILABLE',
      messageKey: 'pos.admin.providerFailed',
    });
    expect(failures).toMatchObject([{ section: 'installation', reason: 'INVALID' }]);
    expect(JSON.stringify(result)).not.toContain('Acme');
  });
});
