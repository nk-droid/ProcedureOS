import { useEffect, useState } from 'react';
import type { ReactNode } from 'react';
import { OverviewScreen } from '../features/overview/OverviewScreen.js';
import { AppDataProvider } from './AppDataProvider.js';
import type { ShellBoot } from './AppRoot.js';
import { Msg } from './i18n/Msg.js';
import { LANDING_ROUTE, createAppHistory } from './routing/history.js';
import type { AppHistory } from './routing/history.js';
import { RouteAnnouncer } from './routing/RouteAnnouncer.js';
import { RouteOutlet } from './routing/RouteOutlet.js';
import { RouterProvider } from './routing/Router.js';
import type { ScreenRegistry } from './routing/screens.js';
import { LoadingState } from './ui/states.js';

/** Screens built so far; every other route of the release renders "not available yet". */
export const WORKSPACE_SCREENS: ScreenRegistry = {
  overview: (props) => <OverviewScreen {...props} />,
};

/** Where the workspace opens when the history holds no route: the project page starts scoped. */
export function initialRoute(boot: Pick<ShellBoot, 'surface' | 'projectKey'>): string {
  return boot.surface === 'UI_PROJECT_PAGE' && boot.projectKey !== undefined
    ? `/project/${boot.projectKey}`
    : LANDING_ROUTE;
}

function useAppHistory(boot: ShellBoot): AppHistory | null {
  const [history, setHistory] = useState<AppHistory | null>(null);
  useEffect(() => {
    let active = true;
    void createAppHistory({
      initial: initialRoute(boot),
      useForge: !boot.harness,
      search: window.location.search,
    }).then((created) => {
      if (active) setHistory(created);
    });
    return () => {
      active = false;
    };
  }, [boot]);
  return history;
}

/** Shell frame (skip link, header, navigation, routed main region) around a given history. */
export function WorkspaceShell({
  history,
  nav,
}: {
  history: AppHistory;
  nav?: ReactNode;
}): React.JSX.Element {
  return (
    <RouterProvider history={history}>
      <RouteAnnouncer>
        <div className="pos-app">
          <a className="pos-skip-link" href="#pos-main">
            <Msg id="pos.shell.skipToMain" />
          </a>
          <header className="pos-header">
            <Msg id="pos.shell.productName" />
          </header>
          <div className="pos-layout">
            {nav}
            <main id="pos-main" className="pos-main" tabIndex={-1}>
              <RouteOutlet screens={WORKSPACE_SCREENS} />
            </main>
          </div>
        </div>
      </RouteAnnouncer>
    </RouterProvider>
  );
}

/** The global page (and project page) app. */
export function WorkspaceApp({ boot }: { boot: ShellBoot }): React.JSX.Element {
  const history = useAppHistory(boot);
  return (
    <AppDataProvider harness={boot.harness}>
      {history === null ? (
        <LoadingState labelId="pos.shell.loading" />
      ) : (
        <WorkspaceShell history={history} />
      )}
    </AppDataProvider>
  );
}
