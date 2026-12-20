/** @vitest-environment jsdom */
import { afterEach, describe, expect, it } from 'vitest';
import { waitFor } from '../../../test/render.js';
import { errResponse, okResponse } from '../../../test/transport.js';
import {
  ORG_ADMIN_CAPS,
  PARTICIPANT_CAPS,
  PRESENTATION_SETTINGS,
  TENANT_ID,
  capabilities,
  fullSettings,
  main,
  mountShell,
  unmountShell,
} from './fixtures.js';

afterEach(unmountShell);

const STATUS = okResponse({
  service: 'procedureos-control-plane',
  version: '1.2.3',
  buildSha: 'abcdef1234567890abcdef1234567890abcdef12',
  environment: 'development',
  invocation: {
    verified: true,
    surface: 'UI_GLOBAL_PAGE',
    principalType: 'USER',
    installationBound: true,
  },
  serverTime: '2026-12-11T12:00:00.000Z',
});

/** `getInstallationDetails` without the optional site URL. */
const SITELESS_DETAILS = {
  tenantId: TENANT_ID,
  environment: 'development',
  cloudId: 'c0ffee00-cafe-4000-8000-000000000001',
  installations: [
    {
      installationId: 'ins_01JF3Z8Q4M7N2P5R6S9T0V1W2X',
      product: 'JIRA',
      appVersion: '1.4.0',
      status: 'ACTIVE',
      installedAt: '2026-12-01T09:00:00.000Z',
      lastSeenAt: '2026-12-11T11:00:00.000Z',
    },
    // Installed before Forge's lifecycle event arrived: no version or install time on record.
    {
      installationId: 'ins_01JF3Z8Q4M7N2P5R6S9T0V1W2Y',
      product: 'CONFLUENCE',
      status: 'UNINSTALLED',
    },
  ],
  dataRegion: 'aws:us-west-2',
  policyVersionNo: 4,
};
const INSTALLATION_DETAILS = { ...SITELESS_DETAILS, siteUrl: 'https://acme.atlassian.net' };

const linkTexts = (root: Element | null): (string | null)[] =>
  [...(root?.querySelectorAll('a') ?? [])].map((anchor) => anchor.textContent);

describe('administration console (T17-018)', () => {
  it('lists the sections an organization admin may open, with per-section rules', async () => {
    const { container } = await mountShell('/admin', { getMyCapabilities: ORG_ADMIN_CAPS });
    const sections = () =>
      main(container).querySelector('nav[aria-label="Administration sections"]');
    await waitFor(() => {
      expect(sections()).not.toBeNull();
    });
    expect(main(container).querySelector('h1')?.textContent).toBe('Administration');
    const listed = linkTexts(sections());
    expect(listed).toContain('Installation');
    expect(listed).toContain('Settings');
    expect(listed).toContain('Roles');
    // Sections without a screen yet, or without a service that fills them, are not listed.
    expect(listed).not.toContain('Scopes');
    expect(listed).not.toContain('Connected products');
    expect(listed).not.toContain('Audit settings');
    // Validation needs `validation.manage` or `claims.publish`, which tenant.admin does not imply.
    expect(listed).not.toContain('Validation & claims');
  });

  it('shows the same filtered sections as the admin side navigation', async () => {
    const { container } = await mountShell('/admin/settings', {
      getMyCapabilities: capabilities({ 'tenant.settings.manage': 'ALLOWED' }),
      getTenantSettings: okResponse(fullSettings()),
    });
    const sideNav = () => container.querySelector('nav[aria-label="ProcedureOS"] .pos-nav__sub');
    await waitFor(() => {
      expect(sideNav()).not.toBeNull();
    });
    expect(linkTexts(sideNav())).toEqual(['Installation', 'Settings']);
  });

  it('tells a non-admin opening /admin directly which role they need', async () => {
    const { container } = await mountShell('/admin', { getMyCapabilities: PARTICIPANT_CAPS });
    await waitFor(() => {
      expect(container.querySelector('[data-testid="pos-permission-denied"]')).not.toBeNull();
    });
    expect(main(container).textContent).toContain('Organization admin');
    expect(main(container).querySelector('nav[aria-label="Administration sections"]')).toBeNull();
  });

  it('shows installation details from the full settings and the control-plane status', async () => {
    const { container } = await mountShell('/admin/installation', {
      getMyCapabilities: ORG_ADMIN_CAPS,
      getTenantSettings: okResponse(fullSettings()),
      getSystemStatus: STATUS,
      getInstallationDetails: okResponse(INSTALLATION_DETAILS),
    });
    await waitFor(() => {
      expect(main(container).textContent).toContain(TENANT_ID);
      expect(main(container).textContent).toContain('1.2.3');
      expect(container.querySelectorAll('[data-testid="pos-installation"]')).toHaveLength(2);
    });
    const text = main(container).textContent;
    expect(text).toContain('Acme Labs');
    expect(text).toContain('Development');
    expect(text).toContain('30 days');
    const site = container.querySelector('[data-testid="pos-installation-site-details"]');
    expect(site?.textContent).toContain('https://acme.atlassian.net');
    expect(site?.textContent).toContain('c0ffee00-cafe-4000-8000-000000000001');
    expect(site?.textContent).toContain('aws:us-west-2');
    expect(site?.textContent).toContain('4');
    const [jira, confluence] = container.querySelectorAll('[data-testid="pos-installation"]');
    expect(jira?.querySelector('h4')?.textContent).toBe('Jira');
    expect(jira?.querySelector('.pos-role__tag')?.textContent).toBe('Installed');
    expect(jira?.textContent).toContain('1.4.0');
    expect(jira?.textContent).toContain('ins_01JF3Z8Q4M7N2P5R6S9T0V1W2X');
    expect(jira?.textContent).not.toContain('Not reported');
    // What the control plane has no record of is said to be not reported, never guessed.
    expect(confluence?.querySelector('h4')?.textContent).toBe('Confluence');
    expect(confluence?.querySelector('.pos-role__tag')?.textContent).toBe('Uninstalled');
    expect(confluence?.textContent.match(/Not reported by the control plane/g)).toHaveLength(3);
    expect(container.querySelector('[data-testid="pos-admin-layout"] h1')?.textContent).toBe(
      'Installation',
    );
  });

  it('says a site URL the control plane does not report is not reported', async () => {
    const { container } = await mountShell('/admin/installation', {
      getMyCapabilities: ORG_ADMIN_CAPS,
      getTenantSettings: okResponse(fullSettings()),
      getSystemStatus: 'hang',
      getInstallationDetails: okResponse({ ...SITELESS_DETAILS, installations: [] }),
    });
    const site = () => container.querySelector('[data-testid="pos-installation-site-details"]');
    await waitFor(() => {
      expect(site()).not.toBeNull();
    });
    expect(site()?.textContent).toContain('Not reported by the control plane');
    expect(main(container).textContent).toContain('no installation of ProcedureOS on record');
    expect(container.querySelector('[data-testid="pos-installation"]')).toBeNull();
  });

  it('shows the installation details to an integration admin without settings access', async () => {
    const { container } = await mountShell('/admin/installation', {
      getMyCapabilities: capabilities({ 'integrations.manage': 'ALLOWED' }),
      getTenantSettings: okResponse(PRESENTATION_SETTINGS),
      getSystemStatus: 'hang',
      getInstallationDetails: okResponse(INSTALLATION_DETAILS),
    });
    await waitFor(() => {
      expect(container.querySelectorAll('[data-testid="pos-installation"]')).toHaveLength(2);
    });
    // The organization panel needs the full settings: its own denied state, the rest still shown.
    expect(container.querySelectorAll('[data-testid="pos-permission-denied"]')).toHaveLength(1);
  });

  it('renders the server refusal of a non-admin opening a section as the denied state', async () => {
    const { container } = await mountShell('/admin/installation', {
      getMyCapabilities: PARTICIPANT_CAPS,
      getTenantSettings: errResponse('FORBIDDEN', {
        messageKey: 'pos.authz.noGrant',
        remediation: {
          kind: 'CONTACT_ROLE',
          messageKey: 'pos.authz.noGrantRemediation',
          roleKey: 'ORG_ADMIN',
        },
      }),
      getSystemStatus: 'hang',
      getInstallationDetails: errResponse('FORBIDDEN', { messageKey: 'pos.authz.noGrant' }),
    });
    await waitFor(() => {
      expect(container.querySelectorAll('[data-testid="pos-permission-denied"]')).toHaveLength(2);
    });
    expect(main(container).textContent).toContain('Organization admin');
    expect(main(container).textContent).not.toContain(TENANT_ID);
  });

  it('treats the presentation-only settings view as no access to installation details', async () => {
    const { container } = await mountShell('/admin/installation', {
      getMyCapabilities: PARTICIPANT_CAPS,
      getTenantSettings: okResponse(PRESENTATION_SETTINGS),
      getSystemStatus: 'hang',
    });
    await waitFor(() => {
      expect(container.querySelector('[data-testid="pos-permission-denied"]')).not.toBeNull();
    });
  });

  it('says scope explanations are not available without claiming any scope is granted', async () => {
    const { container } = await mountShell('/admin/scopes', { getMyCapabilities: ORG_ADMIN_CAPS });
    await waitFor(() => {
      expect(main(container).textContent).toContain('Scope explanations are not available yet');
    });
    // No scope list (and so no granted / not granted entries) is invented.
    expect(main(container).querySelectorAll('li, tr, dt')).toHaveLength(0);
    expect(container.querySelector('[data-pos-tone="success"]')).toBeNull();
  });

  it('says connected products are not available without naming any as installed', async () => {
    const { container } = await mountShell('/admin/products', {
      getMyCapabilities: ORG_ADMIN_CAPS,
    });
    await waitFor(() => {
      expect(main(container).textContent).toContain('Connected products are not available yet');
    });
    expect(container.querySelector('[data-pos-tone="success"]')).toBeNull();
  });

  it('renders a section without a screen as not available yet inside the admin layout', async () => {
    const { container, requests } = await mountShell('/admin/graph', {
      getMyCapabilities: ORG_ADMIN_CAPS,
    });
    await waitFor(() => {
      expect(container.querySelector('[data-testid="pos-admin-layout"]')).not.toBeNull();
    });
    const layout = container.querySelector('[data-testid="pos-admin-layout"]');
    expect(layout?.querySelector('h1')?.textContent).toBe('Teamwork Graph');
    expect(layout?.textContent).toContain('Not available yet');
    expect(linkTexts(layout)).toContain('All administration sections');
    expect(requests.filter((request) => request.path.startsWith('/v1/cmd/'))).toHaveLength(0);
  });
});
