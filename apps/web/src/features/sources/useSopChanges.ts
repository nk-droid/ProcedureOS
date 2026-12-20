import { useQueries } from '@tanstack/react-query';
import type { PrefixedId, SourceView } from '@procedureos/contracts';
import { usePosClient } from '../../app/bridge/PosClientProvider.js';
import type { QueryName, QueryParams } from '../../app/bridge/operations.js';
import { posKeys } from '../../app/query/keys.js';
import { usePosQuery } from '../../app/query/usePosQuery.js';
import type { PosQueryData } from '../../app/query/usePosQuery.js';
import { citationsByAnchor } from './provenance.js';
import { basisOf, byVersion, changesFor, writtenAfter } from './sopChange.js';
import type { ClauseChanges } from './sopChange.js';

export type PinnedVersion = {
  readonly procedureId: PrefixedId<'prc'>;
  readonly versionId: PrefixedId<'pv'>;
};

/** A procedure version that follows an older SOP than the newest imported one. */
export type SopChange = ClauseChanges & {
  readonly versionId: string;
  readonly semver: string;
  readonly sourceId: SourceView['sourceId'];
  readonly sourceTitle: string;
  readonly fromVersion: number;
  readonly toVersion: number;
  /** The newest version published after the change, when there is one: new runs use it. */
  readonly newer?: string;
};

const MAX_SOURCES = 10;

/**
 * Which of these pinned versions follow an older SOP. Nothing beyond the sources is read until a
 * source has been imported twice, which is the only time the question arises. Advisory: while an
 * answer is loading or refused, the version is left out and the screens say nothing about it.
 */
export function useSopChanges(pinned: readonly PinnedVersion[]): readonly SopChange[] {
  const client = usePosClient();
  const query = <Q extends QueryName>(name: Q, params: QueryParams<Q>) => ({
    queryKey: posKeys.query(name, params),
    queryFn: ({ signal }: { signal: AbortSignal }): Promise<PosQueryData<Q>> =>
      client.query(name, params, undefined, { signal }),
  });

  const list = usePosQuery('listSources', {}, { page: { limit: 50 }, enabled: pinned.length > 0 });
  const listed = pinned.length === 0 ? [] : (list.data?.result.items ?? []).slice(0, MAX_SOURCES);
  const views = useQueries({
    queries: listed.map(({ sourceId }) => query('getSource', { sourceId })),
  });
  const sources = views.flatMap((view): SourceView[] => {
    const loaded = view.data?.result;
    if (loaded === undefined || 'restricted' in loaded || loaded.snapshots.length < 2) return [];
    return [loaded];
  });

  const asked = sources.length === 0 ? [] : pinned;
  const procedureIds = [...new Set(asked.map(({ procedureId }) => procedureId))];
  const versionLists = useQueries({
    queries: procedureIds.map((procedureId) => query('listProcedureVersions', { procedureId })),
  });
  const versions = [...new Set(asked.map(({ versionId }) => versionId))].flatMap((versionId) => {
    for (const answer of versionLists) {
      const items = answer.data?.result.items ?? [];
      const version = items.find((item) => item.versionId === versionId);
      if (version?.compilationId !== undefined)
        return [{ version, compilationId: version.compilationId, items }];
    }
    return [];
  });
  const compiled = useQueries({
    queries: versions.map(({ compilationId }) =>
      query('getCompilationResult', { compilationId, include: ['ir'] }),
    ),
  });

  const pairs = versions.flatMap(({ version, items }, index) => {
    const ir = compiled[index]?.data?.result.ir;
    if (ir === undefined) return [];
    const citations = citationsByAnchor(ir);
    const named = new Set(
      [...citations.values()].flat().flatMap(({ snapshotId }) => snapshotId ?? []),
    );
    return sources.flatMap((source) => {
      const [newest] = byVersion(source.snapshots);
      const basis = basisOf(version, named, source.snapshots);
      if (newest === undefined || basis === undefined || basis === newest) return [];
      return [{ version, items, cited: new Set(citations.keys()), source, basis, newest }];
    });
  });
  const diffs = useQueries({
    queries: pairs.map(({ basis, newest }) =>
      query('diffSourceSnapshots', {
        fromSnapshotId: basis.snapshotId,
        toSnapshotId: newest.snapshotId,
      }),
    ),
  });
  // Clause IDs repeat across documents, so a version counts only if this document has its clauses.
  const clauses = useQueries({
    queries: pairs.map(({ basis }) => ({
      queryKey: posKeys.query('getSourceClauses', { snapshotId: basis.snapshotId }, CLAUSE_PAGE),
      queryFn: ({ signal }: { signal: AbortSignal }) =>
        client.query('getSourceClauses', { snapshotId: basis.snapshotId }, CLAUSE_PAGE, {
          signal,
        }),
    })),
  });

  return pairs.flatMap(({ version, items, cited, source, newest }, index): SopChange[] => {
    const diff = diffs[index]?.data?.result;
    const known = clauses[index]?.data?.result.items ?? [];
    if (diff === undefined || 'restricted' in diff) return [];
    if (!known.some((clause) => !('restricted' in clause) && cited.has(clause.anchor))) return [];
    const changes = changesFor(cited, diff);
    if (changes === undefined) return [];
    const newer = items
      .filter((item) => item.state === 'PUBLISHED' && writtenAfter(item, newest))
      .toSorted((a, b) => Date.parse(b.createdAt) - Date.parse(a.createdAt))[0];
    return [
      {
        ...changes,
        versionId: version.versionId,
        semver: version.semver,
        sourceId: source.sourceId,
        sourceTitle: source.title ?? source.externalId,
        fromVersion: diff.fromVersion,
        toVersion: diff.toVersion,
        ...(newer === undefined ? {} : { newer: newer.semver }),
      },
    ];
  });
}

const CLAUSE_PAGE = { limit: 200 } as const;
