import { createContext, useContext } from 'react';
import type { ReactNode } from 'react';
import type { PosClient } from './posClient.js';

const PosClientContext = createContext<PosClient | null>(null);

export function PosClientProvider({
  client,
  children,
}: {
  client: PosClient;
  children: ReactNode;
}): React.JSX.Element {
  return <PosClientContext.Provider value={client}>{children}</PosClientContext.Provider>;
}

/** The control-plane client for the current entry. */
export function usePosClient(): PosClient {
  const client = useContext(PosClientContext);
  if (client === null) throw new Error('usePosClient() outside <PosClientProvider>');
  return client;
}
