/** @vitest-environment jsdom */
import { act } from 'react';
import { afterEach, describe, expect, it } from 'vitest';
import { AppDataProvider } from '../../AppDataProvider.js';
import { posKeys } from '../../query/keys.js';
import { PosTime } from '../../ui/PosTime.js';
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
import { TenantIntlProvider, withHourCycle } from '../TenantIntlProvider.js';

const INSTANT = '2026-12-11T12:00:00.000Z';

const settings = (timezone: string, timeFormat: 'H24' | 'H12') =>
  okResponse({
    view: 'PRESENTATION',
    orgName: 'Acme',
    timezone,
    defaultLanguage: 'en',
    dateFormat: 'ISO_8601',
    timeFormat,
    environment: 'development',
    demoDataEnabled: false,
  });

let view: Rendered | undefined;
afterEach(() => {
  view?.unmount();
  view = undefined;
});

async function mount(answer: Answer | ((call: number) => Answer)) {
  const { transport } = fakeTransport({ getTenantSettings: answer });
  const layer = testDataLayer(transport, noRetryQueryClient());
  view = await render(
    <AppDataProvider harness={false} layer={layer}>
      <TenantIntlProvider>
        <PosTime instant={INSTANT} showZone />
      </TenantIntlProvider>
    </AppDataProvider>,
  );
  const time = () => view?.container.querySelector('time');
  return { layer, time };
}

describe('TenantIntlProvider (T17-019, design §5.7.5)', () => {
  it('re-renders times in the new tenant timezone without changing the stored instant', async () => {
    const { layer, time } = await mount((call) =>
      call === 1 ? settings('UTC', 'H24') : settings('Asia/Tokyo', 'H24'),
    );
    await waitFor(() => {
      expect(time()?.textContent).toContain('12:00');
    });
    expect(time()?.textContent).toContain('UTC');

    // What a saved timezone does: the settings query is invalidated and read again.
    await act(async () => {
      await layer.queryClient.invalidateQueries({ queryKey: posKeys.all('getTenantSettings') });
    });
    await waitFor(() => {
      expect(time()?.textContent).toContain('21:00');
    });
    expect(time()?.textContent).toContain('GMT+9');
    expect(time()?.getAttribute('dateTime')).toBe(INSTANT);
  });

  it('applies the tenant time format as the hour cycle', async () => {
    const { time } = await mount(settings('UTC', 'H12'));
    await waitFor(() => {
      expect(time()?.textContent).toMatch(/12:00\sPM/);
    });
  });

  it('keeps the entry timezone while the settings cannot be read', async () => {
    const { time } = await mount(errResponse('INTERNAL_ERROR'));
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 10));
    });
    expect(time()?.textContent).toContain('12:00');
    expect(time()?.textContent).toContain('UTC');
  });
});

describe('withHourCycle', () => {
  it('adds the hour cycle to the locale', () => {
    expect(withHourCycle('en', 'H24')).toBe('en-u-hc-h23');
    expect(withHourCycle('en-GB', 'H12')).toBe('en-GB-u-hc-h12');
    expect(withHourCycle('en', undefined)).toBe('en');
  });
});
