import { createContext, useCallback, useContext, useState } from 'react';
import type { ReactNode } from 'react';

type Announcement = { readonly id: number; readonly text: string };

const AnnounceContext = createContext<(text: string) => void>(() => undefined);

/**
 * Polite live region that reads the new page title after a route change (S17-DR-017). Each
 * announcement is a fresh node so repeating the same title is still read.
 */
export function RouteAnnouncer({ children }: { children: ReactNode }): React.JSX.Element {
  const [announcement, setAnnouncement] = useState<Announcement | null>(null);
  const announce = useCallback((text: string) => {
    setAnnouncement((previous) => ({ id: (previous?.id ?? 0) + 1, text }));
  }, []);
  return (
    <AnnounceContext.Provider value={announce}>
      {children}
      <div
        className="pos-visually-hidden"
        aria-live="polite"
        aria-atomic="true"
        data-testid="pos-route-announcer"
      >
        {announcement === null ? null : <span key={announcement.id}>{announcement.text}</span>}
      </div>
    </AnnounceContext.Provider>
  );
}

export function useAnnounce(): (text: string) => void {
  return useContext(AnnounceContext);
}
