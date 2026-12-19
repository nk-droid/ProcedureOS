import { useEffect, useState } from 'react';
import { LoadingState } from '@procedureos/ui-kit';
import { AdminLandingScreen, AdminSectionScreen } from '../features/admin/AdminScreens.js';
import { ExecutionWorkspaceScreen } from '../features/executions/ExecutionWorkspaceScreen.js';
import { ExecutionsScreen } from '../features/executions/ExecutionsScreen.js';
import { DraftEditorScreen } from '../features/procedures/draft/DraftEditorScreen.js';
import { ProcedureDetailScreen } from '../features/procedures/ProcedureDetailScreen.js';
import { ProceduresScreen } from '../features/procedures/ProceduresScreen.js';
import { SourceDetailScreen } from '../features/sources/SourceDetailScreen.js';
import { SourcesScreen } from '../features/sources/SourcesScreen.js';
import { OverviewScreen } from '../features/overview/OverviewScreen.js';
import { AppDataProvider } from './AppDataProvider.js';
import type { ShellBoot } from './AppRoot.js';
import { CapabilitiesProvider } from './capabilities/CapabilitiesProvider.js';
import { Msg } from './i18n/Msg.js';
import { TenantIntlProvider } from './i18n/TenantIntlProvider.js';
import { SampleBanner } from '../features/sample/SampleBanner.js';
import { GlobalNav } from './nav/GlobalNav.js';
import type { NavContribution } from './nav/navModel.js';
import { LANDING_ROUTE, createAppHistory } from './routing/history.js';
import type { AppHistory } from './routing/history.js';
import { RouteAnnouncer } from './routing/RouteAnnouncer.js';
import { RouteOutlet } from './routing/RouteOutlet.js';
import { RouterProvider } from './routing/Router.js';
import type { ScreenRegistry } from './routing/screens.js';

/** Screens built so far; every other route of the release renders "not available yet". */
export const WORKSPACE_SCREENS: ScreenRegistry = {
  overview: (props) => <OverviewScreen {...props} />,
  procedures: (props) => <ProceduresScreen {...props} />,
  procedure: (props) => <ProcedureDetailScreen {...props} />,
  procedureVersion: (props) => <ProcedureDetailScreen {...props} />,
  procedureDraft: (props) => <DraftEditorScreen {...props} />,
  executions: (props) => <ExecutionsScreen {...props} />,
  execution: (props) => <ExecutionWorkspaceScreen {...props} />,
  sources: (props) => <SourcesScreen {...props} />,
  source: (props) => <SourceDetailScreen {...props} />,
  admin: (props) => <AdminLandingScreen {...props} />,
  adminSection: (props) => <AdminSectionScreen {...props} />,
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

/**
 * Shell frame around a given history: skip link, the top bar with the capability-aware
 * navigation, and the full-width routed main region.
 */
export function WorkspaceShell({
  history,
  contributions,
}: {
  history: AppHistory;
  /** Industry-pack navigation contributions (none installed yet). */
  contributions?: readonly NavContribution[];
}): React.JSX.Element {
  return (
    <RouterProvider history={history}>
      <CapabilitiesProvider>
        <TenantIntlProvider>
          <RouteAnnouncer>
            <div className="pos-app">
              <a className="pos-skip-link" href="#pos-main">
                <Msg id="pos.shell.skipToMain" />
              </a>
              <SampleBanner />
              <header className="pos-header">
                <GlobalNav {...(contributions === undefined ? {} : { contributions })} />
              </header>
              <div className="pos-layout">
                <main id="pos-main" className="pos-main" tabIndex={-1}>
                  <RouteOutlet screens={WORKSPACE_SCREENS} />
                </main>
              </div>
            </div>
          </RouteAnnouncer>
        </TenantIntlProvider>
      </CapabilitiesProvider>
    </RouterProvider>
  );
}

/** The global page (and project page) app. */
export function WorkspaceApp({ boot }: { boot: ShellBoot }): React.JSX.Element {
  const history = useAppHistory(boot);
  return (
    <AppDataProvider harness={boot.harness}>
      {history === null ? (
        <LoadingState label={<Msg id="pos.shell.loading" />} />
      ) : (
        <WorkspaceShell history={history} />
      )}
    </AppDataProvider>
  );
}
