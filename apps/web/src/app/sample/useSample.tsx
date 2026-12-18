import { createContext, useContext, useSyncExternalStore } from 'react';
import type { ReactNode } from 'react';
import type { SampleState, SampleStore } from './sampleStore.js';

const SampleStoreContext = createContext<SampleStore | null>(null);

export function SampleStoreProvider({
  store,
  children,
}: {
  store: SampleStore;
  children: ReactNode;
}): React.JSX.Element {
  return <SampleStoreContext.Provider value={store}>{children}</SampleStoreContext.Provider>;
}

/** The sample-mode store of the current data layer. */
export function useSampleStore(): SampleStore {
  const store = useContext(SampleStoreContext);
  if (store === null) throw new Error('useSampleStore() outside <AppDataProvider>');
  return store;
}

/** Whether the UI is in the sample workspace, and as whom; re-renders on every change. */
export function useSampleState(): SampleState {
  const store = useSampleStore();
  return useSyncExternalStore(store.subscribe, store.getState, store.getState);
}
