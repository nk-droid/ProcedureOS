/** @vitest-environment jsdom */
import { act } from 'react';
import { afterEach, describe, expect, it } from 'vitest';
import { AppDataProvider } from '../../app/AppDataProvider.js';
import { CapabilitiesProvider } from '../../app/capabilities/CapabilitiesProvider.js';
import { render, waitFor } from '../../test/render.js';
import type { Rendered } from '../../test/render.js';
import {
  SERVER_CORRELATION_ID,
  errResponse,
  fakeTransport,
  noRetryQueryClient,
  okResponse,
  testDataLayer,
} from '../../test/transport.js';
import type { TransportRequest } from '../../app/bridge/transport.js';
import type { Answer } from '../../test/transport.js';
import { ClaimAdministrationCard } from './ClaimAdministrationCard.js';

const settings = (administrationClaimable: boolean) =>
  okResponse({
    view: 'PRESENTATION',
    orgName: '',
    timezone: 'UTC',
    defaultLanguage: 'en',
    dateFormat: 'ISO_8601',
    timeFormat: 'H24',
    environment: 'development',
    demoDataEnabled: false,
    administrationClaimable,
  });

const CLAIMED = okResponse({
  roleMemberId: `rmb_${'01J'.padEnd(26, '0')}`,
  policyVersionId: `apv_${'01J'.padEnd(26, '0')}`,
});

const CAPABILITIES = okResponse({
  policyVersionId: 'v1',
  evaluatedAt: '2026-12-11T12:00:00.000Z',
  principal: 'USER:a',
  tenant: {},
  resources: [],
  omittedCount: 0,
});

type Routes = Readonly<Record<string, Answer | ((call: number) => Answer)>>;

let view: Rendered | undefined;
afterEach(() => {
  view?.unmount();
  view = undefined;
});

async function mount(routes: Routes) {
  const fake = fakeTransport({ getMyCapabilities: CAPABILITIES, ...routes });
  view = await render(
    <AppDataProvider harness={false} layer={testDataLayer(fake.transport, noRetryQueryClient())}>
      <CapabilitiesProvider>
        <ClaimAdministrationCard />
      </CapabilitiesProvider>
    </AppDataProvider>,
  );
  return { container: view.container, requests: fake.requests };
}

const named = (requests: readonly TransportRequest[], name: string) =>
  requests.filter((request) => request.path.endsWith(`/${name}`));

function claimButton(container: HTMLElement): HTMLButtonElement | undefined {
  return [...container.querySelectorAll('button')].find(
    (button) => button.textContent === 'Claim administration' || button.textContent === 'Try again',
  );
}

async function click(button: HTMLButtonElement | undefined): Promise<void> {
  expect(button).toBeDefined();
  await act(async () => {
    button?.click();
    await Promise.resolve();
  });
}

async function shown(container: HTMLElement): Promise<void> {
  await waitFor(() => {
    expect(container.textContent).toContain('Set up ProcedureOS');
  });
}

describe('ClaimAdministrationCard (interim T17-033 slice)', () => {
  it('shows nothing while the tenant has an administrator', async () => {
    const { container, requests } = await mount({ getTenantSettings: settings(false) });
    await waitFor(() => {
      expect(named(requests, 'getTenantSettings')).toHaveLength(1);
    });
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 10));
    });
    expect(container.textContent).toBe('');
  });

  it('shows nothing while loading or when the settings cannot be read', async () => {
    const loading = await mount({ getTenantSettings: 'hang' });
    expect(loading.container.textContent).toBe('');
    view?.unmount();
    const failed = await mount({ getTenantSettings: errResponse('INTERNAL_ERROR') });
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 10));
    });
    expect(failed.container.textContent).toBe('');
  });

  it('explains the claim and offers it while no one administers the tenant', async () => {
    const { container } = await mount({ getTenantSettings: settings(true) });
    await shown(container);
    expect(container.querySelector('h2')?.textContent).toBe('Set up ProcedureOS');
    expect(container.textContent).toContain('A Jira site administrator must claim administration');
    expect(claimButton(container)?.textContent).toBe('Claim administration');
  });

  it('claims with an empty payload, then refreshes settings and capabilities', async () => {
    const { container, requests } = await mount({
      getTenantSettings: (call) => settings(call === 1),
      claimTenantAdministration: CLAIMED,
    });
    await shown(container);
    await waitFor(() => {
      expect(named(requests, 'getMyCapabilities')).toHaveLength(1);
    });
    await click(claimButton(container));
    await waitFor(() => {
      expect(container.textContent).toContain('Administration claimed');
    });
    const [command] = named(requests, 'claimTenantAdministration');
    expect(command?.body).toMatchObject({ command: 'claimTenantAdministration', payload: {} });
    expect(container.querySelector('[role="status"]')?.textContent).toContain(
      'You are now the ProcedureOS administrator',
    );
    await waitFor(() => {
      expect(named(requests, 'getTenantSettings')).toHaveLength(2);
      expect(named(requests, 'getMyCapabilities')).toHaveLength(2);
    });
    // The success message stays while Overview is open, though the tenant is no longer claimable.
    expect(container.textContent).toContain('Administration claimed');
    expect(claimButton(container)).toBeUndefined();
  });

  it('explains that only a site administrator can claim, without offering it again', async () => {
    const { container, requests } = await mount({
      getTenantSettings: settings(true),
      claimTenantAdministration: errResponse('FORBIDDEN', {
        messageKey: 'pos.tenant.claimRequiresSiteAdmin',
      }),
    });
    await shown(container);
    await click(claimButton(container));
    await waitFor(() => {
      expect(container.querySelector('[role="alert"]')).not.toBeNull();
    });
    const alert = container.querySelector('[role="alert"]')?.textContent ?? '';
    expect(alert).toContain('Only an Atlassian site or Jira administrator can claim');
    expect(alert).toContain('Ask a Jira site administrator to open ProcedureOS');
    expect(alert).toContain(SERVER_CORRELATION_ID);
    expect(claimButton(container)).toBeUndefined();
    // S17-DR-020: capabilities are refetched after FORBIDDEN.
    await waitFor(() => {
      expect(named(requests, 'getMyCapabilities')).toHaveLength(2);
    });
  });

  it('offers a retry when the administrator check could not run', async () => {
    const { container, requests } = await mount({
      getTenantSettings: settings(true),
      claimTenantAdministration: (call) =>
        call === 1
          ? errResponse('SOURCE_UNAVAILABLE', {
              messageKey: 'pos.tenant.adminCheckUnavailable',
              retryable: true,
            })
          : CLAIMED,
    });
    await shown(container);
    await click(claimButton(container));
    await waitFor(() => {
      expect(container.querySelector('[role="alert"]')?.textContent).toContain(
        'Your Atlassian administrator status could not be checked',
      );
    });
    expect(claimButton(container)?.textContent).toBe('Try again');
    await click(claimButton(container));
    await waitFor(() => {
      expect(container.textContent).toContain('Administration claimed');
    });
    const keys = named(requests, 'claimTenantAdministration').map(
      (request) => request.body['idempotencyKey'],
    );
    expect(keys).toHaveLength(2);
    // A definite rejection ends the intent; the retry is a new one.
    expect(keys[0]).not.toBe(keys[1]);
  });

  it('hides the card when someone else claimed first', async () => {
    const { container, requests } = await mount({
      getTenantSettings: (call) => settings(call === 1),
      claimTenantAdministration: errResponse('PRECONDITION_FAILED', {
        messageKey: 'pos.tenant.administrationClaimed',
      }),
    });
    await shown(container);
    await click(claimButton(container));
    await waitFor(() => {
      expect(named(requests, 'getTenantSettings')).toHaveLength(2);
      expect(container.textContent).toBe('');
    });
  });

  it('re-reads the outcome and retries with the same key when no answer arrived', async () => {
    const { container, requests } = await mount({
      getTenantSettings: settings(true),
      claimTenantAdministration: (call) => (call <= 2 ? new Error('offline') : CLAIMED),
    });
    await shown(container);
    await click(claimButton(container));
    await waitFor(() => {
      expect(container.querySelector('[role="alert"]')?.textContent).toContain(
        'We could not confirm whether administration was claimed',
      );
    });
    // §5.1.2: the aggregate is re-read 3 s after the outcome became unknown; nothing is resent.
    await waitFor(() => {
      expect(named(requests, 'getTenantSettings')).toHaveLength(2);
      expect(named(requests, 'getMyCapabilities')).toHaveLength(2);
    }, 5_000);
    expect(named(requests, 'claimTenantAdministration')).toHaveLength(2);
    await click(claimButton(container));
    await waitFor(() => {
      expect(container.textContent).toContain('Administration claimed');
    });
    const keys = new Set(
      named(requests, 'claimTenantAdministration').map((request) => request.body['idempotencyKey']),
    );
    expect(keys.size).toBe(1);
  }, 10_000);
});
