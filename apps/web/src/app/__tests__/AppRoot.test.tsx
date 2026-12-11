/** @vitest-environment jsdom */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { AppErrorBoundary, isChunkLoadError } from '../AppErrorBoundary.js';
import { AppRoot, intlSettings, toBootState } from '../AppRoot.js';
import { flush, render } from '../../test/render.js';
import type { Rendered } from '../../test/render.js';

let view: Rendered | undefined;
afterEach(() => {
  view?.unmount();
  view = undefined;
});

const globalPage = { extension: { type: 'jira:globalPage' }, locale: 'en-US', timezone: 'UTC' };

describe('AppRoot', () => {
  it('shows a busy state, then the entry app with the resolved surface', async () => {
    let resolve: (value: unknown) => void = () => undefined;
    const pending = new Promise<unknown>((r) => {
      resolve = r;
    });
    view = await render(
      <AppRoot entry="workspace" loadContext={() => pending} render={(b) => <p>{b.surface}</p>} />,
      { intl: false },
    );
    expect(view.container.querySelector('[aria-busy="true"]')).not.toBeNull();
    resolve(globalPage);
    await flush();
    expect(view.container.textContent).toBe('UI_GLOBAL_PAGE');
  });

  it('renders pos.shell.unsupportedSurface for an unknown module', async () => {
    view = await render(
      <AppRoot
        entry="workspace"
        loadContext={() => Promise.resolve({ extension: { type: 'jira:dashboardGadget' } })}
        render={() => <p>app</p>}
      />,
      { intl: false },
    );
    await flush();
    expect(view.container.querySelector('h1')?.textContent).toBe('This location is not supported');
    expect(view.container.textContent).not.toContain('app');
  });

  it('renders a reload state when the Forge context cannot be read', async () => {
    view = await render(
      <AppRoot
        entry="workspace"
        loadContext={() => Promise.reject(new Error('bridge'))}
        render={() => <p>app</p>}
      />,
      { intl: false },
    );
    await flush();
    expect(view.container.querySelector('[role="alert"] h1')?.textContent).toBe(
      'ProcedureOS could not start',
    );
    expect(view.container.querySelector('button')?.textContent).toBe('Reload');
  });

  it('keeps the Forge locale and timezone for i18n resolution', () => {
    expect(toBootState('workspace', globalPage)).toEqual({
      kind: 'ready',
      boot: {
        entry: 'workspace',
        surface: 'UI_GLOBAL_PAGE',
        forgeLocale: 'en-US',
        forgeTimezone: 'UTC',
        harness: false,
      },
    });
  });

  it('resolves the effective locale and timezone from the Forge context (S17-DR-063)', () => {
    expect(intlSettings({ forgeLocale: 'de_DE', forgeTimezone: 'Europe/Berlin' })).toEqual({
      locale: { messages: 'en', format: 'de-DE' },
      timeZone: 'Europe/Berlin',
    });
    expect(intlSettings(undefined)).toEqual({
      locale: { messages: 'en', format: 'en' },
      timeZone: 'UTC',
    });
    expect(intlSettings({ forgeLocale: 'en_US', forgeTimezone: 'Bad/Zone' }, 'en-XA')).toEqual({
      locale: { messages: 'en-XA', format: 'en' },
      timeZone: 'UTC',
    });
  });
});

function Boom({ error }: { error: Error }): never {
  throw error;
}

describe('AppErrorBoundary', () => {
  it('detects chunk-load failures after a redeploy (E-29)', () => {
    expect(isChunkLoadError(new TypeError('Failed to fetch dynamically imported module: x'))).toBe(
      true,
    );
    expect(isChunkLoadError(Object.assign(new Error('x'), { name: 'ChunkLoadError' }))).toBe(true);
    expect(isChunkLoadError(new Error('Cannot read properties of undefined'))).toBe(false);
    expect(isChunkLoadError('Failed to fetch dynamically imported module')).toBe(false);
  });

  it.each([
    [new TypeError('Importing a module script failed.'), 'A new version is available'],
    [new Error('render failed'), 'Something went wrong'],
  ])('renders the reload state for %s', async (error, title) => {
    // React (dev) reports caught render errors to the console and as window error events.
    const quiet = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const swallow = (event: ErrorEvent): void => {
      event.preventDefault();
    };
    window.addEventListener('error', swallow);
    try {
      view = await render(
        <AppErrorBoundary>
          <Boom error={error} />
        </AppErrorBoundary>,
      );
    } finally {
      window.removeEventListener('error', swallow);
      quiet.mockRestore();
    }
    expect(view.container.querySelector('[role="alert"] h1')?.textContent).toBe(title);
    expect(view.container.querySelector('button')?.textContent).toBe('Reload');
  });
});
