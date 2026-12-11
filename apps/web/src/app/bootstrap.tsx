import { StrictMode } from 'react';
import type { ReactNode } from 'react';
import { createRoot } from 'react-dom/client';
import { AppRoot } from './AppRoot.js';
import type { ShellBoot } from './AppRoot.js';
import type { Entry } from './surface.js';
import './ui/design-tokens.css';
import './ui/shell.css';

/** Mounts an entry into `#root` (`entries/<entry>/index.html`). */
export function mountEntry(entry: Entry, render: (boot: ShellBoot) => ReactNode): void {
  const container = document.getElementById('root');
  if (container === null) throw new Error('Missing #root');
  createRoot(container).render(
    <StrictMode>
      <AppRoot entry={entry} render={render} />
    </StrictMode>,
  );
}
