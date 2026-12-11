import { parseDeepLink } from '@procedureos/contracts';
import { useCapabilities } from '../capabilities/CapabilitiesProvider.js';
import { Msg, useT } from '../i18n/Msg.js';
import { Link, useRouter } from '../routing/Router.js';
import { alwaysVisibleItems, navKeyForRoute, selectNavItems } from './navModel.js';
import type { NavContribution, NavSelection } from './navModel.js';

/**
 * The global navigation (S17-DR-018). While capabilities load only the always-visible items show;
 * if they cannot be loaded, the limited set and a banner (E-02). The current area is marked with
 * `aria-current` and shows its sub-navigation.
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

  return (
    <nav
      className="pos-nav"
      aria-label={t('pos.nav.label')}
      aria-busy={capabilities.status === 'loading'}
    >
      {selection.limited ? (
        <div className="pos-banner" role="status">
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
      <ul className="pos-nav__list">
        {selection.items.map((item) => {
          const active = item.key === activeKey;
          return (
            <li key={item.key}>
              <Link
                to={item.to}
                className={active ? 'pos-nav__link pos-nav__link--active' : 'pos-nav__link'}
                current={route === item.to}
              >
                <Msg id={item.labelId} />
              </Link>
              {active && item.sub.length > 0 ? (
                <ul className="pos-nav__sub">
                  {item.sub.map((sub) => (
                    <li key={sub.key}>
                      <Link to={sub.to} className="pos-nav__link" current={route === sub.to}>
                        <Msg id={sub.labelId} />
                      </Link>
                    </li>
                  ))}
                </ul>
              ) : null}
            </li>
          );
        })}
      </ul>
    </nav>
  );
}
