import { useState } from 'react';
import type { ReactNode } from 'react';
import { QueryClientProvider } from '@tanstack/react-query';
import type { QueryClient } from '@tanstack/react-query';
import { createAppPosClient } from './bridge/appClient.js';
import type { PosError } from './bridge/errors.js';
import type { PosClient, PosClientOptions } from './bridge/posClient.js';
import { PosClientProvider } from './bridge/PosClientProvider.js';
import { invalidateAfterCommand, refreshCapabilitiesAfter } from './query/invalidation.js';
import { createPosQueryClient } from './query/queryClient.js';
import { posKeys } from './query/keys.js';
import { SampleStoreProvider } from './sample/useSample.js';
import { createSampleStore } from './sample/sampleStore.js';
import type { SampleStore } from './sample/sampleStore.js';

export type DataLayer = {
  readonly queryClient: QueryClient;
  readonly client: PosClient;
  readonly sample: SampleStore;
};
export type DataLayerHooks = Required<
  Pick<PosClientOptions, 'onError' | 'onCommandSuccess' | 'requestHeaders'>
>;

/** The server has no sample workspace for this tenant (any more): `SAMPLE_WORKSPACE_NOT_FOUND`. */
function isSampleWorkspaceGone(error: PosError): boolean {
  return (
    error.code === 'PRECONDITION_FAILED' &&
    error.fieldErrors.some((field) => field.code === 'CUSTOM:SAMPLE_WORKSPACE_NOT_FOUND')
  );
}

/** Wires the bridge client to the query cache: declared invalidations and capability refresh. */
export function createDataLayer(
  makeClient: (hooks: DataLayerHooks) => PosClient,
  queryClient: QueryClient = createPosQueryClient(),
  sample: SampleStore = createSampleStore(),
): DataLayer {
  const client = makeClient({
    onError: (error) => {
      void refreshCapabilitiesAfter(queryClient, error);
      // The sample workspace is gone: fall back to the live one.
      if (sample.getState().mode === 'sample' && isSampleWorkspaceGone(error)) sample.drop();
    },
    onCommandSuccess: (name) => {
      void invalidateAfterCommand(queryClient, name);
      if (name === 'loadSampleWorkspace' || name === 'resetSampleWorkspace') {
        // A new sample workspace replaces whatever the cache holds of the old one.
        void queryClient.resetQueries();
      } else if (sample.getState().mode === 'sample') {
        // The checklist reads server state, so it follows every command acted in the sample.
        void queryClient.invalidateQueries({ queryKey: posKeys.all('getSampleTourProgress') });
      }
    },
    requestHeaders: (operation) => sample.headers(operation.name),
  });
  // Another workspace or persona sees other data: nothing cached may carry over.
  let previous = sample.getState();
  sample.subscribe(() => {
    const next = sample.getState();
    if (
      next.mode === previous.mode &&
      next.persona === previous.persona &&
      next.renewals === previous.renewals
    ) {
      return;
    }
    previous = next;
    void queryClient.resetQueries();
  });
  return { queryClient, client, sample };
}

export function AppDataProvider({
  harness,
  children,
  liveOnly = false,
  layer,
}: {
  harness: boolean;
  children: ReactNode;
  /**
   * For surfaces about a real Jira or Confluence object, which the sample workspace does not hold:
   * they ignore the sample choice the workspace app keeps in this browser, and leave it as it is.
   */
  liveOnly?: boolean;
  /** Tests inject a layer with a fake transport. */
  layer?: DataLayer;
}): React.JSX.Element {
  const [{ queryClient, client, sample }] = useState(
    () =>
      layer ??
      createDataLayer(
        (hooks) => createAppPosClient({ harness, ...hooks }),
        undefined,
        liveOnly ? createSampleStore({ storage: null }) : undefined,
      ),
  );
  return (
    <QueryClientProvider client={queryClient}>
      <SampleStoreProvider store={sample}>
        <PosClientProvider client={client}>{children}</PosClientProvider>
      </SampleStoreProvider>
    </QueryClientProvider>
  );
}
