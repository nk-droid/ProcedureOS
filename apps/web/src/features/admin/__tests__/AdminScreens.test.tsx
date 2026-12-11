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
    expect(listed).toContain('Scopes');
    expect(listed).toContain('Audit settings');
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
    });
    await waitFor(() => {
      expect(main(container).textContent).toContain(TENANT_ID);
      expect(main(container).textContent).toContain('1.2.3');
    });
    const text = main(container).textContent;
    expect(text).toContain('Acme Labs');
    expect(text).toContain('Development');
    expect(text).toContain('30 days');
    // The installation query is not served: said so, nothing guessed.
    expect(text).toContain('installation query the control plane does not serve yet');
    expect(container.querySelector('[data-testid="pos-admin-layout"] h1')?.textContent).toBe(
      'Installation',
    );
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
    });
    await waitFor(() => {
      expect(container.querySelector('[data-testid="pos-permission-denied"]')).not.toBeNull();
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
