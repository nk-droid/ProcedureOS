import { useQueries } from '@tanstack/react-query';
import type { ProcedureView } from '@procedureos/contracts';
import type { ProcedureVersionItem } from '../../app/bridge/proposedQueries.js';
import { usePosClient } from '../../app/bridge/PosClientProvider.js';
import { posKeys } from '../../app/query/keys.js';
import { usePosQuery } from '../../app/query/usePosQuery.js';
import { citationsByAnchor } from './provenance.js';

export type AffectedVersion = {
  readonly procedureId: ProcedureView['id'];
  readonly procedureName: string;
  readonly version: ProcedureVersionItem;
  /** The changed clauses (anchors in the older snapshot) the version cites, in anchor order. */
  readonly anchors: readonly string[];
};

export type AffectedVersions =
  | { readonly status: 'LOADING' }
  | { readonly status: 'ERROR' }
  | { readonly status: 'READY'; readonly affected: readonly AffectedVersion[] };

/**
 * The procedure versions whose compiled IR cites one of the changed clauses: the same clause
 * provenance the clause list uses (CMP-012), over every version of every procedure the viewer can
 * list. A version without a compilation cannot cite anything and is left out.
 */
export function useAffectedVersions(changed: ReadonlySet<string>): AffectedVersions {
  const client = usePosClient();
  const procedures = usePosQuery('listProcedures', {}, { page: { limit: 50 } });
  const list = procedures.data?.result.items ?? [];
  const versions = useQueries({
    queries: list.map((procedure) => {
      const params = { procedureId: procedure.id };
      return {
        queryKey: posKeys.query('listProcedureVersions', params),
        queryFn: ({ signal }: { signal: AbortSignal }) =>
          client.query('listProcedureVersions', params, undefined, { signal }),
      };
    }),
  });
  const compiled = list.flatMap((procedure, index) =>
    (versions[index]?.data?.result.items ?? []).flatMap((version) =>
      version.compilationId === undefined
        ? []
        : [
            {
              procedureId: procedure.id,
              procedureName: procedure.name,
              version,
              compilationId: version.compilationId,
            },
          ],
    ),
  );
  const irs = useQueries({
    queries: compiled.map(({ compilationId }) => {
      const params = { compilationId, include: ['ir' as const] };
      return {
        queryKey: posKeys.query('getCompilationResult', params),
        queryFn: ({ signal }: { signal: AbortSignal }) =>
          client.query('getCompilationResult', params, undefined, { signal }),
      };
    }),
  });

  if (procedures.isError || versions.some((q) => q.isError) || irs.some((q) => q.isError)) {
    return { status: 'ERROR' };
  }
  if (procedures.isPending || versions.some((q) => q.isPending) || irs.some((q) => q.isPending)) {
    return { status: 'LOADING' };
  }
  const affected = compiled.flatMap(({ procedureId, procedureName, version }, index) => {
    const ir = irs[index]?.data?.result.ir;
    if (ir === undefined) return [];
    const cited = citationsByAnchor(ir);
    const anchors = [...changed].filter((anchor) => cited.has(anchor)).sort();
    return anchors.length === 0 ? [] : [{ procedureId, procedureName, version, anchors }];
  });
  return { status: 'READY', affected };
}
