import { useState } from 'react';
import type { PrefixedId, ProcedureView } from '@procedureos/contracts';
import type { ProcedureVersionItem } from '../../app/bridge/proposedQueries.js';
import { usePosQuery } from '../../app/query/usePosQuery.js';
import { citationsByAnchor } from './provenance.js';
import type { Citation } from './provenance.js';

export type ProvenanceState =
  | { readonly status: 'LOADING' }
  /** No procedure, no compiled version, or the version query is not served: clauses still show. */
  | { readonly status: 'NONE' }
  | { readonly status: 'ERROR' }
  | {
      readonly status: 'READY';
      readonly version: ProcedureVersionItem;
      readonly citations: ReadonlyMap<string, readonly Citation[]>;
    };

/** The newest published version with a compilation, else the newest version with one. */
export function versionToShow(
  items: readonly ProcedureVersionItem[],
): ProcedureVersionItem | undefined {
  const compiled = items.filter((item) => item.compilationId !== undefined);
  return compiled.find((item) => item.state === 'PUBLISHED') ?? compiled[0];
}

/**
 * The compiled IR of a procedure's version, inverted to clause citations. The procedure is the
 * user's choice; the first one in the library until they pick another.
 */
export function useClauseProvenance(): {
  readonly procedures: readonly ProcedureView[];
  readonly procedureId: string | undefined;
  readonly select: (procedureId: string) => void;
  readonly state: ProvenanceState;
} {
  const [chosen, setChosen] = useState<string | undefined>(undefined);
  const list = usePosQuery('listProcedures', {}, { page: { limit: 50 } });
  const procedures = list.data?.result.items ?? [];
  const procedureId = chosen ?? procedures[0]?.id;
  const versions = usePosQuery(
    'listProcedureVersions',
    { procedureId: (procedureId ?? '') as PrefixedId<'prc'> },
    { enabled: procedureId !== undefined },
  );
  const version = versionToShow(versions.data?.result.items ?? []);
  const compilation = usePosQuery(
    'getCompilationResult',
    { compilationId: (version?.compilationId ?? '') as PrefixedId<'cmp'>, include: ['ir'] },
    { enabled: version?.compilationId !== undefined },
  );

  let state: ProvenanceState;
  if (list.isError || versions.isError || compilation.isError) {
    state = { status: 'ERROR' };
  } else if (list.isPending || (procedureId !== undefined && versions.isPending)) {
    state = { status: 'LOADING' };
  } else if (version === undefined) {
    state = { status: 'NONE' };
  } else if (compilation.isPending) {
    state = { status: 'LOADING' };
  } else {
    const ir = compilation.data.result.ir;
    state =
      ir === undefined
        ? { status: 'NONE' }
        : { status: 'READY', version, citations: citationsByAnchor(ir) };
  }
  return { procedures, procedureId, select: setChosen, state };
}
