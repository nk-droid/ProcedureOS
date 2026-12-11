import { useState } from 'react';
import { SystemStatusCard } from '../features/system/SystemStatusCard.js';
import type { ShellBoot } from './AppRoot.js';
import { createAppPosClient } from './bridge/appClient.js';
import { PosClientProvider } from './bridge/PosClientProvider.js';
import { Msg } from './i18n/Msg.js';

/** The global page (and, later, project page) app: shell frame around the routed screens. */
export function WorkspaceApp({ boot }: { boot: ShellBoot }): React.JSX.Element {
  const [client] = useState(() => createAppPosClient({ harness: boot.harness }));
  return (
    <PosClientProvider client={client}>
      <div className="pos-app">
        <a className="pos-skip-link" href="#pos-main">
          <Msg id="pos.shell.skipToMain" />
        </a>
        <header className="pos-header">
          <Msg id="pos.shell.productName" />
        </header>
        <main id="pos-main" className="pos-main" tabIndex={-1}>
          <SystemStatusCard />
        </main>
      </div>
    </PosClientProvider>
  );
}
