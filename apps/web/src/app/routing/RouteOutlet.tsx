import { Fragment, useEffect, useRef } from 'react';
import { useT } from '../i18n/Msg.js';
import { useAnnounce } from './RouteAnnouncer.js';
import { useRouter } from './Router.js';
import { resolveLocation, routeTitle } from './routes.js';
import type { PageTitle } from './routes.js';
import { ComingSoonScreen, NotAvailableScreen } from './screens.js';
import type { ScreenRegistry } from './screens.js';

const NOT_AVAILABLE_TITLE: PageTitle = { id: 'pos.state.notAvailable.title' };

/**
 * Renders the screen for the current route. Links outside the grammar (including IDs with the
 * wrong prefix) never reach a screen, so they cause no query (S17-DR-013). After each navigation
 * focus moves to the page `<h1>` and the title is announced once (S17-DR-017); the first render
 * leaves focus with the host page.
 */
export function RouteOutlet({ screens }: { screens: ScreenRegistry }): React.JSX.Element {
  const { route } = useRouter();
  const resolved = resolveLocation(route);
  const title = resolved.kind === 'route' ? routeTitle(resolved.link) : NOT_AVAILABLE_TITLE;
  const t = useT();
  const announce = useAnnounce();
  const container = useRef<HTMLDivElement>(null);
  const shown = useRef<string | null>(null);
  const titleText = t(title.id, title.values);

  useEffect(() => {
    if (shown.current === null || shown.current === route) {
      shown.current = route;
      return;
    }
    shown.current = route;
    container.current?.querySelector<HTMLElement>('h1')?.focus();
    announce(titleText);
  }, [route, titleText, announce]);

  let screen: React.ReactNode;
  if (resolved.kind === 'notAvailable') {
    screen = <NotAvailableScreen />;
  } else {
    const render = screens[resolved.link.route];
    screen =
      resolved.availability === 'READY' && render !== undefined ? (
        render({ link: resolved.link, title })
      ) : (
        <ComingSoonScreen link={resolved.link} title={title} />
      );
  }
  return (
    <div ref={container} className="pos-route">
      <Fragment key={route}>{screen}</Fragment>
    </div>
  );
}
