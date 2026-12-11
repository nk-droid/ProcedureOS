import { EmptyState } from '@procedureos/ui-kit';
import { Msg } from '../../../app/i18n/Msg.js';

/**
 * Connected products (design §5.5). Its data is S15 `getConnectedProducts` (Jira, Confluence and
 * JSM installed, contexts linked), which no service serves yet. Until it does the section says so
 * and states nothing about which products are installed (S17-DR-027).
 */
export function ProductsSection(): React.JSX.Element {
  return (
    <EmptyState
      title={<Msg id="pos.admin.products.unavailable.title" />}
      description={<Msg id="pos.admin.products.unavailable" />}
    />
  );
}
