import { EmptyState } from '@procedureos/ui-kit';
import { Msg } from '../../../app/i18n/Msg.js';

/**
 * Scopes & permissions (design §5.5). Its data is S15 `getScopeExplanations` (IF-10: scope,
 * purpose, features, principal context, granted?), which no service serves yet. Until it does the
 * section says so; it never lists scopes from the manifest or claims any is granted, because a
 * declared scope is not proof of a grant (S17-DR-027).
 */
export function ScopesSection(): React.JSX.Element {
  return (
    <EmptyState
      title={<Msg id="pos.admin.scopes.unavailable.title" />}
      description={<Msg id="pos.admin.scopes.unavailable" />}
    />
  );
}
