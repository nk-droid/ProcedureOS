import { useEffect, useState } from 'react';
import type { ReactNode } from 'react';
import { AppErrorBoundary } from './AppErrorBoundary.js';
import { BridgeUnavailableError, getForgeContext } from './bridge/forge.js';
import { PosIntlProvider } from './i18n/IntlProvider.js';
import { resolveSurface } from './surface.js';
import type { Entry, UiSurface } from './surface.js';
import { LoadingState, ReloadButton, StateMessage } from './ui/states.js';

/** What an entry knows once the Forge context is read. */
export type ShellBoot = {
  readonly entry: Entry;
  readonly surface: UiSurface;
  readonly projectKey?: string;
  /** Forge context locale and timezone [VERIFY: SPK-01 Q01]; inputs to §5.7.5 resolution. */
  readonly forgeLocale?: string;
  readonly forgeTimezone?: string;
  /** Local harness outside Forge: fixture context and transport (development builds only). */
  readonly harness: boolean;
};

type BootState =
  | { readonly kind: 'loading' }
  | { readonly kind: 'ready'; readonly boot: ShellBoot }
  | { readonly kind: 'unsupported' }
  | { readonly kind: 'failed' };

const stringField = (context: unknown, key: string): string | undefined => {
  if (typeof context !== 'object' || context === null) return undefined;
  const value = (context as Record<string, unknown>)[key];
  return typeof value === 'string' && value.length > 0 ? value : undefined;
};

/** Reads the Forge context; the local harness substitutes a fixture outside Forge (DEV only). */
export async function loadBootContext(entry: Entry): Promise<unknown> {
  try {
    return await getForgeContext();
  } catch (error) {
    if (import.meta.env.DEV && error instanceof BridgeUnavailableError) {
      const { harnessContext } = await import('./harness/fixtures.js');
      return harnessContext(entry);
    }
    throw error;
  }
}

export function toBootState(entry: Entry, context: unknown): BootState {
  const resolved = resolveSurface(entry, context);
  if (!resolved.ok) return { kind: 'unsupported' };
  const forgeLocale = stringField(context, 'locale');
  const forgeTimezone = stringField(context, 'timezone');
  const harness =
    import.meta.env.DEV &&
    typeof context === 'object' &&
    context !== null &&
    (context as Record<string, unknown>)['__posHarness'] === true;
  return {
    kind: 'ready',
    boot: {
      entry,
      surface: resolved.surface,
      ...(resolved.projectKey === undefined ? {} : { projectKey: resolved.projectKey }),
      ...(forgeLocale === undefined ? {} : { forgeLocale }),
      ...(forgeTimezone === undefined ? {} : { forgeTimezone }),
      harness,
    },
  };
}

/**
 * Root of every entry (T17-001): i18n, the top-level error boundary, Forge context and surface
 * detection; then the entry's own app.
 */
export function AppRoot({
  entry,
  render,
  loadContext = loadBootContext,
}: {
  entry: Entry;
  render: (boot: ShellBoot) => ReactNode;
  loadContext?: (entry: Entry) => Promise<unknown>;
}): React.JSX.Element {
  const [state, setState] = useState<BootState>({ kind: 'loading' });

  useEffect(() => {
    let active = true;
    loadContext(entry).then(
      (context) => {
        if (active) setState(toBootState(entry, context));
      },
      () => {
        if (active) setState({ kind: 'failed' });
      },
    );
    return () => {
      active = false;
    };
  }, [entry, loadContext]);

  return (
    <PosIntlProvider
      {...(state.kind === 'ready' && state.boot.forgeTimezone !== undefined
        ? { timeZone: state.boot.forgeTimezone }
        : {})}
    >
      <AppErrorBoundary>
        <BootContent state={state} render={render} />
      </AppErrorBoundary>
    </PosIntlProvider>
  );
}

function BootContent({
  state,
  render,
}: {
  state: BootState;
  render: (boot: ShellBoot) => ReactNode;
}): ReactNode {
  switch (state.kind) {
    case 'loading':
      return (
        <main className="pos-main">
          <LoadingState labelId="pos.shell.loading" />
        </main>
      );
    case 'unsupported':
      return (
        <main className="pos-main">
          <StateMessage
            headingLevel={1}
            tone="warning"
            titleId="pos.shell.unsupportedSurface.title"
            bodyId="pos.shell.unsupportedSurface"
          />
        </main>
      );
    case 'failed':
      return (
        <main className="pos-main">
          <StateMessage
            headingLevel={1}
            tone="danger"
            role="alert"
            titleId="pos.shell.contextUnavailable.title"
            bodyId="pos.shell.contextUnavailable"
            actions={<ReloadButton />}
          />
        </main>
      );
    case 'ready':
      return render(state.boot);
  }
}
