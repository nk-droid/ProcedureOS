import { Component } from 'react';
import type { ReactNode } from 'react';
import { ErrorState } from '@procedureos/ui-kit';
import { Msg } from './i18n/Msg.js';
import { ReloadButton } from './ui/ReloadButton.js';

/**
 * A lazily loaded chunk that no longer exists, typically after a redeploy while the page was open
 * (E-29). Matches the messages of Chromium, Firefox and Safari and Vite's preload error.
 */
export function isChunkLoadError(error: unknown): boolean {
  if (!(error instanceof Error)) return false;
  if (error.name === 'ChunkLoadError') return true;
  return /Failed to fetch dynamically imported module|Importing a module script failed|error loading dynamically imported module|Unable to preload CSS|Failed to load module script/i.test(
    error.message,
  );
}

type State = { readonly error: unknown };

/** Top-level boundary for each entry: a crash renders a reload state instead of a blank page. */
export class AppErrorBoundary extends Component<{ children: ReactNode }, State> {
  override state: State = { error: undefined };

  static getDerivedStateFromError(error: unknown): State {
    return { error: error ?? new Error('Unknown render error') };
  }

  override render(): ReactNode {
    const { error } = this.state;
    if (error === undefined) return this.props.children;
    const newVersion = isChunkLoadError(error);
    return (
      <main className="pos-main">
        <ErrorState
          headingLevel={1}
          announce
          tone={newVersion ? 'warning' : 'danger'}
          title={<Msg id={newVersion ? 'pos.shell.newVersion.title' : 'pos.shell.crash.title'} />}
          message={<Msg id={newVersion ? 'pos.shell.newVersion' : 'pos.shell.crash'} />}
          actions={<ReloadButton />}
        />
      </main>
    );
  }
}
