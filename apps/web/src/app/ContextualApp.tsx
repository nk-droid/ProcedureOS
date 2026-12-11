import { EmptyState } from '@procedureos/ui-kit';
import { Msg } from './i18n/Msg.js';

/**
 * Placeholder for the contextual entries (issue panel, macro, admin page) until their features
 * land (T17-018, T17-030, T17-031). No Forge module serves these bundles yet (S15).
 */
export function ContextualApp(): React.JSX.Element {
  return (
    <main className="pos-main">
      <EmptyState
        headingLevel={1}
        title={<Msg id="pos.shell.comingSoon.title" />}
        description={<Msg id="pos.shell.contextualPlaceholder" />}
      />
    </main>
  );
}
