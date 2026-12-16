import type { CompilationSummary, Instant } from '@procedureos/contracts';
import type { ResolvedResource } from '@procedureos/kernel';
import type { StoredCompilation } from '../infra/compilation-results.js';

export function summaryOf(c: StoredCompilation, deduplicated: boolean): CompilationSummary {
  return {
    compilationId: c.id as CompilationSummary['compilationId'],
    procedureId: c.procedureId as CompilationSummary['procedureId'],
    draftId: c.draftId as CompilationSummary['draftId'],
    draftRevision: c.draftRevision,
    purpose: c.purpose,
    status: c.status,
    counts: { ...c.counts },
    hashes: {
      sourceHash: c.sourceHash,
      semanticHash: c.semanticHash,
      irHash: c.irHash,
      artifactHash: c.artifactHash,
    },
    compilerVersion: c.compilerVersion,
    irVersion: c.irVersion,
    durationMs: c.durationMs,
    createdAt: c.createdAt as Instant,
    semanticBoundaryNotice: 'pos.compiler.semanticBoundary',
    deduplicated,
  };
}

/**
 * The tenant's procedure catalog as a resource: compilations and the diagnostic catalog are read
 * with tenant-wide `procedure.read` (R1 cut; per-procedure scoping needs S09's resource loader).
 */
export function compilerCatalogResource(loadedAt: Instant): ResolvedResource {
  return {
    ref: { kind: 'PROCEDURE', id: 'catalog' },
    facts: {
      kind: 'PROCEDURE',
      procedureId: 'catalog',
      ownerAccountIds: [],
      loadedAt,
      loadedBy: 'compiler',
    },
  };
}
