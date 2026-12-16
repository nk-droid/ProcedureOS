import type {
  PrefixedId,
  ProcedureVersionReader,
  ReleaseManifest,
  TenantId,
  Tx,
} from '@procedureos/contracts';
import { DomainRejection, KernelError } from '@procedureos/kernel';
import { listPublishedManifests, readArtifactRow } from '../infra/version-repository.js';
import type { CompilerPort } from '../ports/compiler.js';

/** IF-25 `getArtifact`'s answer: the published manifest and the canonical IR it pins. */
export type PublishedArtifact = Awaited<ReturnType<ProcedureVersionReader['getArtifact']>>;

/**
 * The published artifact of a version, read through the stored compilation the manifest names.
 * A version is served only once its IR is verified: the IR's hash recomputed now must equal the
 * `irHash` the version was submitted with and the manifest records, and the manifest must name the
 * compilation the candidate was built from. Any mismatch fails closed (`DEPENDENCY_UNAVAILABLE`):
 * no caller may run, assign or decide on an IR that is not the one that was reviewed.
 */
async function loadArtifact(
  compiler: Pick<CompilerPort, 'getCompiledIr'>,
  tx: Tx,
  tenantId: TenantId | null,
  id: string,
): Promise<PublishedArtifact> {
  const row = await readArtifactRow(tx, tenantId, id);
  if (row === null) {
    throw new DomainRejection('NOT_FOUND', { reason: 'VERSION_NOT_PUBLISHED' });
  }
  const manifest = row.manifest as ReleaseManifest;
  const failed = (reason: string): never => {
    throw new KernelError('DEPENDENCY_UNAVAILABLE', `artifact of ${id}: ${reason}`);
  };
  if (manifest.ir.hash !== row.irHash || manifest.ir.compilationId !== row.compilationId) {
    failed('manifest does not pin the submitted IR');
  }
  const stored = await compiler.getCompiledIr(tx, row.tenantId, row.compilationId);
  if (stored === null) failed('compilation not stored');
  if (stored?.computedIrHash !== row.irHash) failed('IR hash mismatch');
  return {
    manifest,
    ir: stored?.ir,
    artifactHash: row.artifactHash,
    signatureStatus: row.signatureStatus,
    integrityStatus: 'VERIFIED',
  };
}

/**
 * S09's `ProcedureVersionReader` (IF-25) over the publication record and the compiler's stored IR.
 * `getArtifact` serves S11 and S13 in the caller's tenant; `pinnedArtifact` is the runtime's
 * context-free IR source (S10 `IrSource`), scoped by the tenant transaction it runs in.
 */
export function createVersionReader(deps: {
  readonly compiler: Pick<CompilerPort, 'getCompiledIr'>;
}): ProcedureVersionReader & {
  pinnedArtifact(tx: Tx, versionId: PrefixedId<'pv'>): Promise<PublishedArtifact>;
} {
  return {
    getArtifact: (tx, ctx, id) => loadArtifact(deps.compiler, tx, ctx.tenantId, id),
    pinnedArtifact: (tx, versionId) => loadArtifact(deps.compiler, tx, null, versionId),
    async listDependents(tx, ctx, dep) {
      const published = await listPublishedManifests(tx, ctx.tenantId);
      return published
        .filter(({ manifest }) =>
          ((manifest as Partial<ReleaseManifest>).dependencies ?? []).some(
            (d) =>
              d.kind === dep.kind &&
              d.key === dep.key &&
              (dep.version === undefined || d.version === dep.version),
          ),
        )
        .map(
          ({ id }) => id as Awaited<ReturnType<ProcedureVersionReader['listDependents']>>[number],
        );
    },
  };
}
