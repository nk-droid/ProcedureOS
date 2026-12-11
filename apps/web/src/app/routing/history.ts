import { createForgeHistory } from '../bridge/forge.js';
import type { ForgeHistory } from '../bridge/forge.js';

/** The route the shell opens when the history holds none. */
export const LANDING_ROUTE = '/overview';

/** Navigation state as a route string (`/path?query`), the deep-link format (S17-DR-014). */
export type AppHistory = {
  readonly current: () => string;
  push(route: string): void;
  replace(route: string): void;
  back(): void;
  /** Subscribes to every change, including back and forward. */
  readonly listen: (listener: () => void) => () => void;
  readonly kind: 'forge' | 'memory';
};

export function fromForgeHistory(history: ForgeHistory): AppHistory {
  return {
    kind: 'forge',
    current: () => `${history.location.pathname}${history.location.search}`,
    push: (route) => {
      history.push(route);
    },
    replace: (route) => {
      history.replace(route);
    },
    back: () => {
      history.goBack();
    },
    listen: (listener) => history.listen(listener),
  };
}

/** In-memory history: the S17-DR-016 fallback, the local harness and tests. */
export function createMemoryHistory(initial: string): AppHistory {
  const entries = [initial];
  let index = 0;
  const listeners = new Set<() => void>();
  const notify = (): void => {
    for (const listener of [...listeners]) listener();
  };
  return {
    kind: 'memory',
    current: () => entries[index] ?? initial,
    push(route) {
      entries.splice(index + 1, entries.length, route);
      index = entries.length - 1;
      notify();
    },
    replace(route) {
      entries[index] = route;
      notify();
    },
    back() {
      if (index === 0) return;
      index -= 1;
      notify();
    },
    listen(listener) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
  };
}

/**
 * The `route` query parameter of the page URL, the documented fallback for opening a deep link
 * when Forge history is unavailable (S17-DR-016, design §5.2).
 */
export function routeFromSearch(search: string): string | undefined {
  const route = new URLSearchParams(search).get('route') ?? '';
  return route.startsWith('/') ? route : undefined;
}

/**
 * Forge page history when the host provides it, otherwise a memory history seeded from `?route=`
 * [VERIFY: SPK-01 Q01]. An empty history is pointed at `initial` without adding an entry.
 */
export async function createAppHistory(options: {
  readonly initial: string;
  readonly useForge: boolean;
  readonly search?: string;
}): Promise<AppHistory> {
  const seeded =
    (options.search === undefined ? undefined : routeFromSearch(options.search)) ?? options.initial;
  if (options.useForge) {
    try {
      const history = fromForgeHistory(await createForgeHistory());
      const current = history.current();
      if (current === '' || current === '/') history.replace(seeded);
      return history;
    } catch {
      // Fall back to the memory router below.
    }
  }
  return createMemoryHistory(seeded);
}
