import { createContext, useCallback, useContext, useMemo, useSyncExternalStore } from 'react';
import type { MouseEvent, ReactNode } from 'react';
import type { AppHistory } from './history.js';
import { effectiveRoute } from './routes.js';

export type NavigateOptions = { readonly replace?: boolean };

export type RouterValue = {
  /** The current route string; the empty route is already mapped to the landing page. */
  readonly route: string;
  readonly navigate: (route: string, options?: NavigateOptions) => void;
  readonly back: () => void;
};

const RouterContext = createContext<RouterValue | null>(null);

export function RouterProvider({
  history,
  children,
}: {
  history: AppHistory;
  children: ReactNode;
}): React.JSX.Element {
  const raw = useSyncExternalStore(history.listen, history.current);
  const navigate = useCallback(
    (route: string, options?: NavigateOptions) => {
      if (options?.replace === true) history.replace(route);
      else if (route !== history.current()) history.push(route);
    },
    [history],
  );
  const back = useCallback(() => {
    history.back();
  }, [history]);
  const value = useMemo<RouterValue>(
    () => ({ route: effectiveRoute(raw), navigate, back }),
    [raw, navigate, back],
  );
  return <RouterContext.Provider value={value}>{children}</RouterContext.Provider>;
}

export function useRouter(): RouterValue {
  const router = useContext(RouterContext);
  if (router === null) throw new Error('useRouter outside RouterProvider');
  return router;
}

/** In-app link: a real anchor for semantics, navigated through the router. */
export function Link({
  to,
  className,
  current,
  children,
}: {
  to: string;
  className?: string;
  /** Marks the link as the current page for assistive technology. */
  current?: boolean;
  children: ReactNode;
}): React.JSX.Element {
  const { navigate } = useRouter();
  const onClick = (event: MouseEvent<HTMLAnchorElement>): void => {
    // Inside the Forge iframe a raw href would leave the app, so every activation is routed.
    event.preventDefault();
    navigate(to);
  };
  return (
    <a
      href={to}
      onClick={onClick}
      {...(className === undefined ? {} : { className })}
      {...(current === true ? { 'aria-current': 'page' as const } : {})}
    >
      {children}
    </a>
  );
}
