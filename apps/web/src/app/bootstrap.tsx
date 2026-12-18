import { StrictMode } from 'react';
import type { ReactNode } from 'react';
import { createRoot } from 'react-dom/client';
import { AppRoot } from './AppRoot.js';
import type { ShellBoot } from './AppRoot.js';
import { enableForgeTheme } from './bridge/forge.js';
import type { Entry } from './surface.js';
import './ui/design-tokens.css';
import './ui/shell.css';
import './ui/components.css';

/**
 * Mounts an entry into `#root` (`entries/<entry>/index.html`) and asks the host for its colour
 * theme; the page renders light until (and unless) the host answers.
 */
export function mountEntry(entry: Entry, render: (boot: ShellBoot) => ReactNode): void {
  const container = document.getElementById('root');
  if (container === null) throw new Error('Missing #root');
  void enableForgeTheme();
  createRoot(container).render(
    <StrictMode>
      <AppRoot entry={entry} render={render} />
    </StrictMode>,
  );
}
