import type { CSSProperties, MouseEvent } from 'react';
import { token } from '@atlaskit/tokens';
import type { TraceLinkView } from '../../views/trace.js';

const linkStyle: CSSProperties = { color: token('color.link') };

/**
 * A real link, so it works from the keyboard and opens in a new tab with a modifier. A plain
 * click goes to `onNavigate` when given, letting the app route it.
 */
export function NavLink({
  link,
  onNavigate,
}: {
  link: TraceLinkView;
  onNavigate?: ((link: TraceLinkView) => void) | undefined;
}): React.JSX.Element {
  const onClick = (event: MouseEvent<HTMLAnchorElement>): void => {
    if (onNavigate === undefined) return;
    if (event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) {
      return;
    }
    event.preventDefault();
    onNavigate(link);
  };
  return (
    <a href={link.href} style={linkStyle} onClick={onClick}>
      {link.label}
    </a>
  );
}
