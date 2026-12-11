import type { ReactNode } from 'react';
import type { DeepLink } from '@procedureos/contracts';
import { EmptyState, NotAvailableState } from '@procedureos/ui-kit';
import { Msg } from '../i18n/Msg.js';
import { LANDING_ROUTE } from './history.js';
import { Link } from './Router.js';
import type { PageTitle } from './routes.js';

/** Props every routed screen receives: the parsed, validated link and its page title. */
export type ScreenProps = { readonly link: DeepLink; readonly title: PageTitle };

/** The page `<h1>`; focus moves here after each navigation (S17-DR-017). */
export function PageHeader({ title }: { title: PageTitle }): React.JSX.Element {
  return (
    <h1 className="pos-page-title" tabIndex={-1}>
      <Msg id={title.id} {...(title.values === undefined ? {} : { values: title.values })} />
    </h1>
  );
}

function OverviewLink(): React.JSX.Element {
  return (
    <Link to={LANDING_ROUTE} className="pos-button pos-button--subtle">
      <Msg id="pos.routing.goToOverview" />
    </Link>
  );
}

/** A route of this release whose screen is not built yet. Placeholder until the area ships. */
export function ComingSoonScreen({ title }: ScreenProps): React.JSX.Element {
  return (
    <>
      <PageHeader title={title} />
      <EmptyState
        title={<Msg id="pos.shell.comingSoon.title" />}
        description={<Msg id="pos.shell.comingSoon" />}
        actions={<OverviewLink />}
      />
    </>
  );
}

/**
 * Malformed links, unknown routes and routes not served here. The copy never says why (feature
 * flag, release, permission), matching the resource-level not-available state (S17-DR-025).
 */
export function NotAvailableScreen(): React.JSX.Element {
  return <NotAvailableState headingLevel={1} actions={<OverviewLink />} />;
}

export type ScreenRegistry = Readonly<
  Partial<Record<DeepLink['route'], (props: ScreenProps) => ReactNode>>
>;
