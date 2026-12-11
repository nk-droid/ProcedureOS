import type { ReactNode } from 'react';
import { buildDeepLink } from '@procedureos/contracts';
import { Msg, useT } from '../../app/i18n/Msg.js';
import { ROLE_TEMPLATE_NAME_IDS } from '../../app/i18n/roleNames.js';
import type { PageTitle } from '../../app/routing/routes.js';
import { Link } from '../../app/routing/Router.js';
import { PageHeader } from '../../app/routing/screens.js';

/** The role a console refusal names when the server names none: the console is for admins. */
export function useAdminRoleName(): string {
  const t = useT();
  return t(ROLE_TEMPLATE_NAME_IDS.ORG_ADMIN);
}

/** Frame of every section: a way back to the console, the page heading, then the section. */
export function AdminLayout({
  title,
  children,
}: {
  title: PageTitle;
  children: ReactNode;
}): React.JSX.Element {
  return (
    <div className="pos-admin" data-testid="pos-admin-layout">
      <p className="pos-admin__back">
        <Link to={buildDeepLink('admin', {})} className="pos-button pos-button--subtle">
          <Msg id="pos.admin.back" />
        </Link>
      </p>
      <PageHeader title={title} />
      {children}
    </div>
  );
}
