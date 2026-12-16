/** @vitest-environment jsdom */
import { AdminHealthOverview } from '@procedureos/contracts';
import { afterEach, describe, expect, it } from 'vitest';
import { buttonNamed, click, find } from '../../../test/input.js';
import { waitFor } from '../../../test/render.js';
import { okResponse } from '../../../test/transport.js';
import { ORG_ADMIN_CAPS, capabilities, main, mountShell, unmountShell } from './fixtures.js';
import type { Routes } from './fixtures.js';
import { FORBIDDEN, bodyOf, named } from './mappingHarness.js';

afterEach(unmountShell);

const NOW = '2026-12-11T12:00:00.000Z';
const EARLIER = '2026-12-11T11:52:00.000Z';
const ulid = (seed: string) => seed.padEnd(26, '0');
const UNAVAILABLE = { status: 'UNAVAILABLE', messageKey: 'pos.admin.providerUnavailable' };
const FAILED = { status: 'UNAVAILABLE', messageKey: 'pos.admin.providerFailed' };

const INSTALLATION = {
  status: 'OK',
  asOf: NOW,
  environment: 'production',
  products: [
    { product: 'JIRA', appVersion: '1.4.0', status: 'ACTIVE' },
    { product: 'CONFLUENCE', status: 'UNINSTALLED' },
  ],
  policyVersionNo: 7,
};

const BACKGROUND = {
  status: 'OK',
  asOf: NOW,
  jobs: { pending: 4, running: 1, failedLast24h: 2, oldestPendingAgeSeconds: 9_600 },
  outbox: { pending: 0, oldestPendingAgeSeconds: null },
  deadLetters: { open: 3, replaying: 0 },
};

const EVENTS = {
  status: 'OK',
  asOf: NOW,
  last24hCount: 3,
  latest: [
    {
      deadLetterId: `dlq_${ulid('01JDEAD1')}`,
      kind: 'INBOUND_EVENT',
      eventId: `ibe_${ulid('01JEVENT1')}`,
      task: 'tenancy.lifecycle-apply',
      code: 'PERMANENT:SCHEMA',
      status: 'OPEN',
      at: '2026-12-11T11:00:00.000Z',
    },
    {
      deadLetterId: `dlq_${ulid('01JDEAD2')}`,
      kind: 'EVENT_DELIVERY',
      eventId: `obx_${ulid('01JEVENT2')}`,
      task: 'outbox.deliver',
      consumerKey: 'notifications.digest',
      code: 'TASK_TIMEOUT',
      status: 'RESOLVED',
      at: '2026-12-11T10:00:00.000Z',
    },
  ],
};

/** What the control plane serves today: S15's and T03-025's providers are not delivered. */
const TODAY = {
  asOf: NOW,
  installation: INSTALLATION,
  scopes: UNAVAILABLE,
  integrations: UNAVAILABLE,
  failedIntegrationJobs: UNAVAILABLE,
  eventProcessingFailures: EVENTS,
  backgroundJobs: BACKGROUND,
  permissionGaps: UNAVAILABLE,
};

/** Every provider answering, the S15 ones as stand-ins. */
const EVERY_PROVIDER = {
  ...TODAY,
  scopes: {
    status: 'OK',
    asOf: NOW,
    required: [
      { scope: 'read:jira-work', granted: true, explanationKey: 'pos.integrations.scope.readJira' },
      { scope: 'write:jira-work', granted: false, explanationKey: 'pos.authz.noGrant' },
      { scope: 'read:me', granted: 'UNKNOWN', explanationKey: 'pos.integrations.scope.readMe' },
    ],
  },
  integrations: {
    status: 'OK',
    asOf: NOW,
    adapters: [
      { key: 'adapter:jira', health: 'FAILING', lastCheckedAt: EARLIER, dataOrigin: 'LIVE' },
      { key: 'adapter:confluence', health: 'UNKNOWN', dataOrigin: 'LIVE' },
    ],
  },
  failedIntegrationJobs: {
    status: 'OK',
    asOf: NOW,
    last7dCount: 1,
    latest: [
      {
        jobId: `ijb_${ulid('01JJ0B1')}`,
        adapter: 'adapter:jira',
        code: 'UPSTREAM_UNAVAILABLE',
        status: 'FAILED_PERMANENT',
        at: EARLIER,
      },
    ],
  },
  permissionGaps: {
    status: 'OK',
    asOf: NOW,
    gaps: [
      {
        kind: 'MAPPING_EMPTY',
        subjectRef: 'mapping:compliance',
        severity: 'HIGH',
        messageKey: 'pos.admin.gap.mappingEmpty',
        remediationKey: 'pos.authz.roleMappingUnmappedRemediation',
      },
    ],
  },
};

async function openHealth(routes: Routes) {
  const mounted = await mountShell('/admin/health', {
    getMyCapabilities: ORG_ADMIN_CAPS,
    ...routes,
  });
  await waitFor(() => {
    expect(
      main(mounted.container).querySelector('[data-testid="pos-data-boundary"]'),
    ).not.toBeNull();
    expect(main(mounted.container).querySelector('[data-pos-region="LOADING"]')).toBeNull();
  });
  const section = (name: string): HTMLElement =>
    find(main(mounted.container), `[data-testid="pos-health-section"][data-section="${name}"]`);
  return { ...mounted, section };
}

const textOf = (root: HTMLElement, testId: string) =>
  root.querySelector(`[data-testid="${testId}"]`)?.textContent;

describe('health section (ADM-007, T03-024)', () => {
  it('fixtures match the S03 contract', () => {
    for (const fixture of [TODAY, EVERY_PROVIDER]) {
      expect(AdminHealthOverview.parse(fixture)).toStrictEqual(fixture);
    }
  });

  it('shows what is served today and says which providers are not connected', async () => {
    const { container, section, requests } = await openHealth({
      getAdminHealthOverview: okResponse(TODAY),
    });
    expect(bodyOf(named(requests, 'getAdminHealthOverview')[0])?.params).toStrictEqual({});
    expect(container.querySelector('[data-testid="pos-admin-layout"] h1')?.textContent).toBe(
      'Health',
    );
    // Not connected is not a failure: no partial-data banner.
    expect(container.querySelector('[data-testid="pos-partial-data"]')).toBeNull();

    const installation = section('installation');
    expect(installation.dataset['status']).toBe('OK');
    expect(textOf(installation, 'pos-health-status')).toBe('Current');
    expect(installation.querySelector('time')?.getAttribute('dateTime')).toBe(NOW);
    expect(installation.textContent).toContain('Production');
    expect(installation.textContent).toContain('7');
    const products = installation.querySelectorAll('[data-testid="pos-health-product"]');
    expect([...products].map((item) => item.querySelector('h4')?.textContent)).toStrictEqual([
      'Jira',
      'Confluence',
    ]);
    expect(products[0]?.textContent).toContain('1.4.0');
    expect(products[1]?.textContent).toContain('Not reported by the control plane');

    const events = section('eventProcessingFailures');
    expect(textOf(events, 'pos-health-count')).toBe(
      '3 events failed processing in the last 24 hours.',
    );
    expect(events.textContent).toContain('The newest 2 are listed.');
    const failures = events.querySelectorAll('[data-testid="pos-health-event-failure"]');
    expect([...failures].map((item) => item.querySelector('h3')?.textContent)).toStrictEqual([
      'tenancy.lifecycle-apply',
      'outbox.deliver',
    ]);
    expect(failures[0]?.textContent).toContain('PERMANENT:SCHEMA');
    expect(failures[1]?.textContent).toContain('notifications.digest');

    expect(textOf(section('backgroundJobs'), 'pos-health-pending')).toBe('4');
    expect(textOf(section('backgroundJobs'), 'pos-health-open')).toBe('3');

    for (const name of ['scopes', 'integrations', 'failedIntegrationJobs', 'permissionGaps']) {
      const part = section(name);
      expect(part.dataset['status']).toBe('UNAVAILABLE');
      expect(textOf(part, 'pos-health-status')).toBe('Not available');
      expect(textOf(part, 'pos-health-message')).toContain('not connected in this release');
      // Nothing stands in for the missing data: no lists, figures or times.
      expect(part.querySelectorAll('li, dl, time')).toHaveLength(0);
    }
  });

  it('renders every provider, keeping unknown grants unknown and unknown keys as codes', async () => {
    const { section } = await openHealth({
      getAdminHealthOverview: okResponse(EVERY_PROVIDER),
    });
    const scopes = [...section('scopes').querySelectorAll('[data-testid="pos-health-scope"]')];
    expect(
      scopes.map((item) => [
        item.querySelector('h3')?.textContent,
        item.querySelector('.pos-role__tag')?.textContent,
      ]),
    ).toStrictEqual([
      ['read:jira-work', 'Granted'],
      ['write:jira-work', 'Not granted'],
      ['read:me', 'Not known'],
    ]);
    // A key the catalog does not have is shown as the key, never as invented text.
    expect(scopes[0]?.textContent).toContain('pos.integrations.scope.readJira');
    expect(scopes[1]?.textContent).toContain('None of your roles allows this action.');

    const adapters = section('integrations').querySelectorAll('[data-testid="pos-health-adapter"]');
    expect(adapters[0]?.textContent).toContain('Failing');
    expect(adapters[0]?.querySelector('time')?.getAttribute('dateTime')).toBe(EARLIER);
    expect(adapters[1]?.textContent).toContain('Unknown');
    expect(adapters[1]?.textContent).toContain('Not reported by the control plane');

    const jobs = section('failedIntegrationJobs');
    expect(textOf(jobs, 'pos-health-count')).toBe('1 integration job failed in the last 7 days.');
    expect(jobs.textContent).not.toContain('are listed');
    const [job] = jobs.querySelectorAll('[data-testid="pos-health-integration-job"]');
    expect(job?.querySelector('[data-testid="pos-status-badge"]')?.textContent).toContain(
      'Failed permanently',
    );
    expect(job?.textContent).toContain('UPSTREAM_UNAVAILABLE');

    const gaps = section('permissionGaps');
    expect(textOf(gaps, 'pos-health-count')).toBe('1 permission gap found.');
    const [gap] = gaps.querySelectorAll('[data-testid="pos-health-gap"]');
    expect(gap?.querySelector('h3')?.textContent).toBe('pos.admin.gap.mappingEmpty');
    expect(gap?.textContent).toContain('High');
    expect(gap?.textContent).toContain('mapping:compliance');
    expect(gap?.textContent).toContain('Ask an administrator to set up the required role.');
  });

  it('shows stale data with its time and names failed providers in the partial banner', async () => {
    const { container, section } = await openHealth({
      getAdminHealthOverview: okResponse({
        ...EVERY_PROVIDER,
        integrations: {
          ...EVERY_PROVIDER.integrations,
          status: 'DEGRADED',
          asOf: EARLIER,
          messageKey: 'pos.admin.providerStale',
        },
        scopes: FAILED,
        failedIntegrationJobs: FAILED,
      }),
    });
    const banner = container.querySelector('[data-testid="pos-partial-data"]');
    expect(banner?.textContent).toContain(
      'Not loaded: Atlassian scopes and Failed integration jobs.',
    );

    const integrations = section('integrations');
    expect(integrations.dataset['status']).toBe('DEGRADED');
    expect(textOf(integrations, 'pos-health-status')).toBe('Earlier data');
    expect(
      integrations.querySelector('[data-testid="pos-health-as-of"] time')?.getAttribute('dateTime'),
    ).toBe(EARLIER);
    expect(textOf(integrations, 'pos-health-message')).toContain('What it last reported');
    expect(integrations.querySelectorAll('[data-testid="pos-health-adapter"]')).toHaveLength(2);

    const scopes = section('scopes');
    expect(textOf(scopes, 'pos-health-message')).toContain('reported nothing in the last 10');
    expect(scopes.querySelectorAll('li, dl, time')).toHaveLength(0);
  });

  it('asks again on refresh', async () => {
    const { container, requests } = await openHealth({
      getAdminHealthOverview: okResponse(TODAY),
    });
    await click(buttonNamed(main(container), 'Refresh'));
    await waitFor(() => {
      expect(named(requests, 'getAdminHealthOverview')).toHaveLength(2);
    });
  });

  it('renders the server refusal as the denied state, with no section', async () => {
    const { container } = await openHealth({
      getMyCapabilities: capabilities({ 'tenant.settings.manage': 'ALLOWED' }),
      getAdminHealthOverview: FORBIDDEN,
    });
    await waitFor(() => {
      expect(container.querySelector('[data-testid="pos-permission-denied"]')).not.toBeNull();
    });
    expect(main(container).textContent).toContain('Organization admin');
    expect(container.querySelector('[data-testid="pos-health-section"]')).toBeNull();
  });
});
