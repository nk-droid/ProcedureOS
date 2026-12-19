import { AppDataProvider } from '../../app/AppDataProvider.js';
import type { ShellBoot } from '../../app/AppRoot.js';
import { CapabilitiesProvider } from '../../app/capabilities/CapabilitiesProvider.js';
import { TenantIntlProvider } from '../../app/i18n/TenantIntlProvider.js';
import { IssuePanel } from './IssuePanel.js';

/**
 * The `jira:issuePanel` app: the shared data layer around the panel for the open issue. The issue
 * is a real one, so the panel always uses the live workspace: a run started in the sample workspace
 * could never be linked to it.
 */
export function IssuePanelApp({ boot }: { boot: ShellBoot }): React.JSX.Element {
  return (
    <AppDataProvider harness={boot.harness} liveOnly>
      <CapabilitiesProvider>
        <TenantIntlProvider>
          <IssuePanel issue={boot.issue} />
        </TenantIntlProvider>
      </CapabilitiesProvider>
    </AppDataProvider>
  );
}
