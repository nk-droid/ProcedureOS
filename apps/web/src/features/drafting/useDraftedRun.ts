import { useQueries } from '@tanstack/react-query';
import type { DraftingRunSummary, PrefixedId, SourceSummary } from '@procedureos/contracts';
import { usePosClient } from '../../app/bridge/PosClientProvider.js';
import { posKeys } from '../../app/query/keys.js';
import { usePosQuery } from '../../app/query/usePosQuery.js';

export type DraftedRun = {
  readonly run: DraftingRunSummary;
  readonly source: SourceSummary;
};

/** Sources scanned for the run that made a draft (the library is small in R1). */
const SOURCES_SCANNED = 20;

/**
 * The drafting run that produced a draft, if any. The draft views carry no origin yet, so the
 * runs of the viewer's sources are matched on `draftId`. `undefined` while reading or when the
 * draft was written by hand.
 */
export function useDraftedRun(draftId: PrefixedId<'drf'> | undefined): DraftedRun | undefined {
  const client = usePosClient();
  const sources = usePosQuery(
    'listSources',
    {},
    { page: { limit: 50 }, enabled: draftId !== undefined },
  );
  const list = (sources.data?.result.items ?? []).slice(0, SOURCES_SCANNED);
  const runs = useQueries({
    queries: list.map((source) => {
      const params = { sourceId: source.sourceId };
      return {
        queryKey: posKeys.query('listDraftingRuns', params, { limit: 50 }),
        queryFn: ({ signal }: { signal: AbortSignal }) =>
          client.query('listDraftingRuns', params, { limit: 50 }, { signal }),
        enabled: draftId !== undefined,
      };
    }),
  });
  if (draftId === undefined) return undefined;
  for (const [index, source] of list.entries()) {
    const run = runs[index]?.data?.result.items.find((item) => item.draftId === draftId);
    if (run !== undefined) return { run, source };
  }
  return undefined;
}
