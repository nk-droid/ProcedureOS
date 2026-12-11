import type { ReactNode } from 'react';
import { StatePanel, StateText } from '../internal/StatePanel.js';
import type { StateHeadingLevel } from '../internal/StatePanel.js';

export type EmptyStateProps = {
  title: ReactNode;
  description?: ReactNode;
  /** The permitted primary action, if any (design §5.1.1). */
  actions?: ReactNode;
  headingLevel?: StateHeadingLevel;
};

/**
 * A region that loaded and has nothing to show. Callers use it only for settled data: an empty
 * list whose source did not limit coverage, never a failed or partial load (S17-DR-027).
 */
export function EmptyState({
  title,
  description,
  actions,
  headingLevel,
}: EmptyStateProps): React.JSX.Element {
  return (
    <StatePanel
      tone="neutral"
      icon="information"
      title={title}
      headingLevel={headingLevel}
      actions={actions}
      testId="pos-empty-state"
      state="EMPTY"
    >
      {description === undefined ? null : <StateText>{description}</StateText>}
    </StatePanel>
  );
}
