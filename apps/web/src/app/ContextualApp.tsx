import { StateMessage } from './ui/states.js';

/**
 * Placeholder for the contextual entries (issue panel, macro, admin page) until their features
 * land (T17-018, T17-030, T17-031). No Forge module serves these bundles yet (S15).
 */
export function ContextualApp(): React.JSX.Element {
  return (
    <main className="pos-main">
      <StateMessage
        headingLevel={1}
        titleId="pos.shell.comingSoon.title"
        bodyId="pos.shell.contextualPlaceholder"
      />
    </main>
  );
}
