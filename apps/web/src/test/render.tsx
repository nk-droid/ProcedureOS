import { act } from 'react';
import type { ReactNode } from 'react';
import { createRoot } from 'react-dom/client';
import { PosIntlProvider } from '../app/i18n/IntlProvider.js';

/**
 * Minimal component-test harness (jsdom): renders into a detached container inside `act`, with the
 * UI message catalog. Tests opt into jsdom with `@vitest-environment jsdom`.
 */
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

export type Rendered = {
  readonly container: HTMLElement;
  rerender(ui: ReactNode): Promise<void>;
  unmount(): void;
};

export async function render(ui: ReactNode, options: { intl?: boolean } = {}): Promise<Rendered> {
  const container = document.createElement('div');
  document.body.append(container);
  const root = createRoot(container);
  const wrap = (node: ReactNode): ReactNode =>
    options.intl === false ? node : <PosIntlProvider>{node}</PosIntlProvider>;
  await act(async () => {
    root.render(wrap(ui));
    await Promise.resolve();
  });
  return {
    container,
    async rerender(next) {
      await act(async () => {
        root.render(wrap(next));
        await Promise.resolve();
      });
    },
    unmount() {
      act(() => {
        root.unmount();
      });
      container.remove();
    },
  };
}

/** Lets React and pending promises settle until `check` passes (real timers only). */
export async function waitFor(check: () => void, timeoutMs = 1_000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    try {
      check();
      return;
    } catch (error) {
      if (Date.now() > deadline) throw error;
    }
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 5));
    });
  }
}

/** Flushes pending promises and effects. */
export async function flush(times = 3): Promise<void> {
  for (let i = 0; i < times; i += 1) {
    await act(async () => {
      await Promise.resolve();
    });
  }
}
