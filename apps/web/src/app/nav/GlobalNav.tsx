import { parseDeepLink } from '@procedureos/contracts';
import { useCapabilities } from '../capabilities/CapabilitiesProvider.js';
import { Msg, useT } from '../i18n/Msg.js';
import { Link, useRouter } from '../routing/Router.js';
import { AppMark, GearIcon } from '../ui/AppMark.js';
import { alwaysVisibleItems, navKeyForRoute, selectNavItems } from './navModel.js';
import type { NavContribution, NavSelection } from './navModel.js';

/**
 * The global navigation (S17-DR-018) as the top bar: the app mark, one tab per area, and
 * administration behind a gear at the end. While capabilities load only the always-visible items
 * show; if they cannot be loaded, the limited set and a banner (E-02). The current page is marked
 * with `aria-current`; the current area's sub-navigation is a second row under the tabs.
 */
export function GlobalNav({
  contributions = [],
}: {
  contributions?: readonly NavContribution[];
}): React.JSX.Element {
  const t = useT();
  const capabilities = useCapabilities();
  const { route } = useRouter();
  const link = parseDeepLink(route);
  const activeKey = link === null ? undefined : navKeyForRoute(link);

  let selection: NavSelection;
  switch (capabilities.status) {
    case 'ready':
      selection = selectNavItems(capabilities.caps, contributions);
      break;
    case 'unavailable':
      selection = selectNavItems(undefined);
      break;
    case 'loading':
      selection = { items: alwaysVisibleItems(), limited: false };
      break;
  }

  // Administration sits behind the gear at the end of the bar; every other item is a tab.
  const tabs = selection.items.filter((item) => item.key !== 'admin');
  const admin = selection.items.find((item) => item.key === 'admin');
  const active = selection.items.find((item) => item.key === activeKey);
  const linkClass = (key: string): string =>
    key === activeKey ? 'pos-nav__link pos-nav__link--active' : 'pos-nav__link';

  return (
    <nav
      className="pos-nav"
      aria-label={t('pos.nav.label')}
      aria-busy={capabilities.status === 'loading'}
    >
      <span className="pos-brand">
        <AppMark />
        <span className="pos-brand__name">
          <Msg id="pos.shell.productName" />
        </span>
      </span>
      <ul className="pos-nav__list">
        {tabs.map((item) => (
          <li key={item.key}>
            <Link to={item.to} className={linkClass(item.key)} current={route === item.to}>
              <Msg id={item.labelId} />
            </Link>
          </li>
        ))}
      </ul>
      <ul className="pos-nav__end">
        {admin === undefined ? null : (
          <li>
            <Link
              to={admin.to}
              className={`${linkClass(admin.key)} pos-nav__icon`}
              current={route === admin.to}
            >
              <GearIcon />
              <span className="pos-visually-hidden">
                <Msg id={admin.labelId} />
              </span>
            </Link>
          </li>
        )}
      </ul>
      {selection.limited ? (
        <div className="pos-banner pos-nav__banner" role="status">
          <Msg id="pos.nav.limited" />
          {capabilities.status === 'unavailable' ? (
            <button
              type="button"
              className="pos-button pos-button--subtle"
              onClick={capabilities.refresh}
            >
              <Msg id="pos.state.retry" />
            </button>
          ) : null}
        </div>
      ) : null}
      {active === undefined || active.sub.length === 0 ? null : (
        <div className="pos-nav__subrow">
          <ul className="pos-nav__sub" aria-label={t(active.labelId)}>
            {active.sub.map((sub) => (
              <li key={sub.key}>
                <Link to={sub.to} className="pos-nav__link" current={route === sub.to}>
                  <Msg id={sub.labelId} />
                </Link>
              </li>
            ))}
          </ul>
        </div>
      )}
    </nav>
  );
}
