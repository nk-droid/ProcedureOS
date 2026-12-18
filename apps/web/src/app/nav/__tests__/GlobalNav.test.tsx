/** @vitest-environment jsdom */
import { act } from 'react';
import { afterEach, describe, expect, it } from 'vitest';
import { AppDataProvider } from '../../AppDataProvider.js';
import { WorkspaceShell } from '../../WorkspaceApp.js';
import { createMemoryHistory } from '../../routing/history.js';
import { render, waitFor } from '../../../test/render.js';
import type { Rendered } from '../../../test/render.js';
import {
  errResponse,
  fakeTransport,
  noRetryQueryClient,
  okResponse,
  testDataLayer,
} from '../../../test/transport.js';
import type { Answer } from '../../../test/transport.js';

const caps = (tenant: Record<string, string>) =>
  okResponse({
    policyVersionId: 'pv1',
    evaluatedAt: '2026-12-11T12:00:00.000Z',
    principal: 'USER:test',
    tenant,
    resources: [],
    omittedCount: 0,
  });

let view: Rendered | undefined;
afterEach(() => {
  view?.unmount();
  view = undefined;
});

async function mount(
  initial: string,
  routes: Readonly<Record<string, Answer | ((call: number) => Answer)>>,
) {
  const fake = fakeTransport(routes);
  const history = createMemoryHistory(initial);
  view = await render(
    <AppDataProvider harness={false} layer={testDataLayer(fake.transport, noRetryQueryClient())}>
      <WorkspaceShell history={history} />
    </AppDataProvider>,
  );
  return { container: view.container, requests: fake.requests, history };
}

const navLabels = (root: HTMLElement): (string | null)[] =>
  [...root.querySelectorAll('nav > ul > li > a')].map((anchor) => anchor.textContent);

describe('GlobalNav (S17-DR-018 – S17-DR-020)', () => {
  it('shows only the items the tenant-level capabilities allow, in order', async () => {
    const { container, requests } = await mount('/overview', {
      getMyCapabilities: caps({ 'tenant.admin': 'ALLOWED', 'integrations.manage': 'ALLOWED' }),
      getSystemStatus: 'hang',
    });
    await waitFor(() => {
      expect(navLabels(container)).toEqual(['Overview', 'Integrations', 'Administration']);
    });
    const capabilityCall = requests.find((r) => r.path === '/v1/query/getMyCapabilities');
    expect(capabilityCall?.body).toMatchObject({ params: { resources: [], includeTenant: true } });
    expect(container.querySelector('nav')?.getAttribute('aria-label')).toBe('ProcedureOS');
    // Administration is the gear at the end of the bar, named for assistive technology.
    const gear = container.querySelector('nav .pos-nav__end a');
    expect(gear?.querySelector('svg')).not.toBeNull();
    expect(gear?.textContent).toBe('Administration');
    expect(container.querySelectorAll('nav .pos-nav__list a')).toHaveLength(2);
  });

  it('still renders a hidden area opened directly (S17-AC-001)', async () => {
    const { container } = await mount('/admin', {
      getMyCapabilities: caps({ 'tenant.admin': 'DENIED', 'analytics.read': 'DENIED' }),
    });
    await waitFor(() => {
      expect(navLabels(container)).toEqual(['Overview']);
    });
    expect(container.querySelector('main h1')?.textContent).toBe('Administration');
  });

  it('falls back to the limited navigation with a banner when capabilities fail (E-02)', async () => {
    const { container } = await mount('/overview', {
      getMyCapabilities: errResponse('DEPENDENCY_UNAVAILABLE', { retryable: true }),
      getSystemStatus: 'hang',
    });
    await waitFor(() => {
      expect(navLabels(container)).toEqual(['Overview', 'My tasks']);
    });
    expect(container.querySelector('nav [role="status"]')?.textContent).toContain(
      'Navigation is limited',
    );
  });

  it('refetches capabilities after FORBIDDEN and updates the navigation', async () => {
    const { container, requests, history } = await mount('/tasks', {
      getMyCapabilities: (call) => caps({ 'tenant.admin': call === 1 ? 'ALLOWED' : 'DENIED' }),
      getSystemStatus: errResponse('FORBIDDEN'),
    });
    await waitFor(() => {
      expect(navLabels(container)).toEqual(['Overview', 'Integrations', 'Administration']);
    });
    // The revocation surfaces as FORBIDDEN on the next server call.
    await act(async () => {
      history.push('/overview');
      await Promise.resolve();
    });
    await waitFor(() => {
      expect(navLabels(container)).toEqual(['Overview']);
    });
    expect(requests.filter((r) => r.path === '/v1/query/getMyCapabilities')).toHaveLength(2);
  });

  it('expands the current area and marks the current page', async () => {
    const { container } = await mount('/tasks?queue=team', {
      getMyCapabilities: errResponse('DEPENDENCY_UNAVAILABLE'),
    });
    await waitFor(() => {
      expect(container.querySelectorAll('.pos-nav__sub a')).toHaveLength(3);
    });
    const current = container.querySelector('nav [aria-current="page"]');
    expect(current?.textContent).toBe('Team');
  });
});
