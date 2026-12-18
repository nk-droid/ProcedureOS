/** @vitest-environment jsdom */
import { act } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { AppDataProvider } from '../../AppDataProvider.js';
import { WorkspaceShell } from '../../WorkspaceApp.js';
import { render, waitFor } from '../../../test/render.js';
import type { Rendered } from '../../../test/render.js';
import {
  fakeTransport,
  noRetryQueryClient,
  okResponse,
  testDataLayer,
} from '../../../test/transport.js';
import { createMemoryHistory } from '../history.js';
import type { AppHistory } from '../history.js';
import { RouteAnnouncer } from '../RouteAnnouncer.js';
import { RouteOutlet } from '../RouteOutlet.js';
import { Link, RouterProvider } from '../Router.js';
import { PageHeader } from '../screens.js';
import type { ScreenRegistry } from '../screens.js';

const RUN = 'run_01JABCDEFGHJKMNPQRSTVWXYZ0';
const STATUS = {
  service: 'procedureos-control-plane',
  version: '1.2.3',
  buildSha: '0'.repeat(40),
  environment: 'development',
  invocation: {
    verified: true,
    surface: 'UI_GLOBAL_PAGE',
    principalType: 'USER',
    installationBound: true,
  },
  serverTime: '2026-12-11T12:00:00.000Z',
};

let view: Rendered | undefined;
afterEach(() => {
  view?.unmount();
  view = undefined;
});

async function mountShell(initial: string) {
  const history = createMemoryHistory(initial);
  const fake = fakeTransport({ getSystemStatus: okResponse(STATUS) });
  view = await render(
    <AppDataProvider harness={false} layer={testDataLayer(fake.transport, noRetryQueryClient())}>
      <WorkspaceShell history={history} />
    </AppDataProvider>,
  );
  return { history, container: view.container, requests: fake.requests };
}

const h1 = (root: HTMLElement): HTMLElement | null => root.querySelector('main h1');
const announcer = (root: HTMLElement): HTMLElement | null =>
  root.querySelector('[data-testid="pos-route-announcer"]');

async function go(history: AppHistory, route: string): Promise<void> {
  await act(async () => {
    history.push(route);
    await Promise.resolve();
  });
}

describe('workspace routing (S17-DR-013, S17-DR-017)', () => {
  it('lands on the overview with system status, leaving focus with the host page', async () => {
    const { container, requests } = await mountShell('');
    expect(h1(container)?.textContent).toBe('Overview');
    await waitFor(() => {
      expect(container.textContent).toContain('1.2.3');
    });
    expect(requests.map((request) => request.path).sort()).toEqual([
      '/v1/query/getMyCapabilities',
      '/v1/query/getSampleWorkspace',
      '/v1/query/getSystemStatus',
      '/v1/query/getTenantSettings',
      '/v1/query/listExecutions',
      '/v1/query/listProcedures',
      '/v1/query/listSources',
    ]);
    expect(document.activeElement).toBe(document.body);
    expect(announcer(container)?.textContent).toBe('');
  });

  it('moves focus to the new h1 and announces the title once per navigation', async () => {
    const { history, container } = await mountShell('/overview');
    const added: string[] = [];
    const observer = new MutationObserver((records) => {
      for (const record of records) {
        for (const node of record.addedNodes) added.push(node.textContent ?? '');
      }
    });
    const region = announcer(container);
    if (region === null) throw new Error('announcer missing');
    observer.observe(region, { childList: true, subtree: true });

    await go(history, '/executions');
    expect(h1(container)?.textContent).toBe('Runs');
    expect(document.activeElement).toBe(h1(container));
    await go(history, `/executions/${RUN}?tab=evidence`);
    expect(h1(container)?.textContent).toBe('Execution');
    expect(document.activeElement).toBe(h1(container));
    await act(async () => {
      history.back();
      await Promise.resolve();
    });
    expect(h1(container)?.textContent).toBe('Runs');
    expect(document.activeElement).toBe(h1(container));

    await act(async () => {
      await Promise.resolve();
    });
    observer.disconnect();
    expect(added).toEqual(['Runs', 'Execution', 'Runs']);
  });

  it('renders not-available for malformed IDs and unreleased routes without any query', async () => {
    const { history, container, requests } = await mountShell('/tasks');
    expect(h1(container)?.textContent).toBe('My tasks');
    // Only the shell's own capability and tenant-settings queries; the routes below add nothing.
    await waitFor(() => {
      expect(requests.map((request) => request.path).toSorted()).toEqual([
        '/v1/query/getMyCapabilities',
        '/v1/query/getTenantSettings',
      ]);
    });
    for (const route of ['/executions/run_X', `/approvals/${RUN}`, '/intelligence', '/issue']) {
      await go(history, route);
      expect(h1(container)?.textContent).toBe('This item is not available');
      expect(document.activeElement).toBe(h1(container));
    }
    expect(requests).toHaveLength(2);
  });

  it('navigates through in-app links', async () => {
    const { history, container } = await mountShell('/tasks');
    const link = [...container.querySelectorAll('a')].find(
      (anchor) => anchor.textContent === 'Go to Overview',
    );
    expect(link?.getAttribute('href')).toBe('/overview');
    await act(async () => {
      link?.click();
      await Promise.resolve();
    });
    expect(history.current()).toBe('/overview');
    expect(h1(container)?.textContent).toBe('Overview');
  });
});

describe('RouteOutlet', () => {
  it('never renders a screen for a link outside the grammar', async () => {
    const execution = vi.fn(() => null);
    const screens: ScreenRegistry = {
      overview: ({ title }) => <PageHeader title={title} />,
      execution,
    };
    const history = createMemoryHistory('/overview');
    view = await render(
      <RouterProvider history={history}>
        <RouteAnnouncer>
          <RouteOutlet screens={screens} />
          <Link to={`/executions/${RUN.toLowerCase()}`}>bad</Link>
        </RouteAnnouncer>
      </RouterProvider>,
    );
    await act(async () => {
      view?.container.querySelector('a')?.click();
      await Promise.resolve();
    });
    expect(execution).not.toHaveBeenCalled();
    expect(view.container.querySelector('h1')?.textContent).toBe('This item is not available');
  });
});
