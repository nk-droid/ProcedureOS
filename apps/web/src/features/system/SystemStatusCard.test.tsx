/** @vitest-environment jsdom */
import { act } from 'react';
import { afterEach, describe, expect, it } from 'vitest';
import { AppDataProvider } from '../../app/AppDataProvider.js';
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
import type { Answer } from '../../test/transport.js';
import { SystemStatusCard } from './SystemStatusCard.js';

const STATUS = {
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
};

let view: Rendered | undefined;
afterEach(() => {
  view?.unmount();
  view = undefined;
});

async function mount(answer: Answer | ((call: number) => Answer)) {
  const fake = fakeTransport({ getSystemStatus: answer });
  view = await render(
    <AppDataProvider harness={false} layer={testDataLayer(fake.transport, noRetryQueryClient())}>
      <SystemStatusCard />
    </AppDataProvider>,
  );
  return { container: view.container, requests: fake.requests };
}

describe('SystemStatusCard', () => {
  it('shows the verified status with the response correlation ID', async () => {
    const { container } = await mount(okResponse(STATUS));
    await waitFor(() => {
      expect(container.textContent).toContain('1.2.3');
    });
    expect(container.querySelector('h2')?.textContent).toBe('Control plane');
    expect(container.querySelector('.pos-home__status-line')?.textContent).toBe('Connected');
    // The table is folded behind "Technical details".
    const details = container.querySelector('details[data-testid="system-details"]');
    expect(details?.hasAttribute('open')).toBe(false);
    expect(details?.querySelector('dl')).not.toBeNull();
    expect(container.textContent).toContain('abcdef1');
    expect(container.textContent).toContain('UI_GLOBAL_PAGE');
    expect(container.textContent).toContain(SERVER_CORRELATION_ID);
    expect(container.querySelector('time')?.getAttribute('dateTime')).toMatch(/Z$/);
  });

  it('shows a loading state until the response arrives', async () => {
    const { container } = await mount('hang');
    expect(container.querySelector('[aria-busy="true"]')).not.toBeNull();
  });

  it('shows the mapped error with its reference and retries on request', async () => {
    const { container, requests } = await mount((call) =>
      call === 1 ? errResponse('DEPENDENCY_UNAVAILABLE', { retryable: true }) : okResponse(STATUS),
    );
    await waitFor(() => {
      expect(container.querySelector('[data-testid="pos-error-state"]')).not.toBeNull();
    });
    expect(container.textContent).toContain(SERVER_CORRELATION_ID);
    const retry = [...container.querySelectorAll('button')].find(
      (button) => button.textContent === 'Try again',
    );
    expect(retry).toBeDefined();
    await act(async () => {
      retry?.click();
      await Promise.resolve();
    });
    await waitFor(() => {
      expect(container.textContent).toContain('1.2.3');
    });
    expect(requests).toHaveLength(2);
  });
});
