import { useState } from 'react';
import type { ReactNode } from 'react';
import { QueryClientProvider } from '@tanstack/react-query';
import type { QueryClient } from '@tanstack/react-query';
import { createAppPosClient } from './bridge/appClient.js';
import type { PosClient, PosClientOptions } from './bridge/posClient.js';
import { PosClientProvider } from './bridge/PosClientProvider.js';
import { invalidateAfterCommand, refreshCapabilitiesAfter } from './query/invalidation.js';
import { createPosQueryClient } from './query/queryClient.js';

export type DataLayer = { readonly queryClient: QueryClient; readonly client: PosClient };
export type DataLayerHooks = Required<Pick<PosClientOptions, 'onError' | 'onCommandSuccess'>>;

/** Wires the bridge client to the query cache: declared invalidations and capability refresh. */
export function createDataLayer(
  makeClient: (hooks: DataLayerHooks) => PosClient,
  queryClient: QueryClient = createPosQueryClient(),
): DataLayer {
  const client = makeClient({
    onError: (error) => {
      void refreshCapabilitiesAfter(queryClient, error);
    },
    onCommandSuccess: (name) => {
      void invalidateAfterCommand(queryClient, name);
    },
  });
  return { queryClient, client };
}

export function AppDataProvider({
  harness,
  children,
  layer,
}: {
  harness: boolean;
  children: ReactNode;
  /** Tests inject a layer with a fake transport. */
  layer?: DataLayer;
}): React.JSX.Element {
  const [{ queryClient, client }] = useState(
    () => layer ?? createDataLayer((hooks) => createAppPosClient({ harness, ...hooks })),
  );
  return (
    <QueryClientProvider client={queryClient}>
      <PosClientProvider client={client}>{children}</PosClientProvider>
    </QueryClientProvider>
  );
}
