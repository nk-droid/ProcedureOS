import type { ReactNode } from 'react';
import { useUiKitText } from '../../i18n/useUiKitText.js';
import { StatePanel, StateText } from '../internal/StatePanel.js';
import type { StateHeadingLevel } from '../internal/StatePanel.js';

export type PermissionDeniedStateProps = {
  /** Display name of the role that grants access, as the server named it. */
  requiredRole?: string;
  headingLevel?: StateHeadingLevel;
  actions?: ReactNode;
};

/**
 * An area or list the server refused (`FORBIDDEN`, design §5.1.1). It names the role to ask for
 * when known, never a hidden record (S17-DR-021).
 */
export function PermissionDeniedState({
  requiredRole,
  headingLevel,
  actions,
}: PermissionDeniedStateProps): React.JSX.Element {
  const { t } = useUiKitText();
  return (
    <StatePanel
      tone="neutral"
      icon="locked"
      title={t('pos.state.permissionDenied.title')}
      headingLevel={headingLevel}
      actions={actions}
      testId="pos-permission-denied"
      state="DENIED"
    >
      <StateText>{t('pos.state.permissionDenied.body')}</StateText>
      {requiredRole === undefined ? null : (
        <StateText>
          {t('pos.state.permissionDenied.requiredRole', { role: requiredRole })}
        </StateText>
      )}
    </StatePanel>
  );
}
