import type { Instant, TenantId, Tx } from '@procedureos/contracts';
import type { ResolvedResource } from '@procedureos/kernel';
import { readProcedure } from '../infra/procedure-repository.js';
import { readPdlDocument, readPublication, readVersion } from '../infra/version-repository.js';
import { procedureResource } from './catalog.js';

/*
 * In-process reads for the drafter (S07): the procedure it drafts into, as an authorization
 * resource, and the published base version a patch run starts from.
 */

export type DraftingProcedure = {
  readonly procedureId: string;
  readonly key: string;
  readonly name: string;
  readonly status: 'ACTIVE' | 'ARCHIVED';
  readonly latestPublishedSemver: string | null;
  readonly resource: ResolvedResource;
};

export async function readDraftingProcedure(
  tx: Tx,
  tenantId: TenantId,
  procedureId: string,
  loadedAt: Instant,
): Promise<DraftingProcedure | null> {
  const procedure = await readProcedure(tx, tenantId, procedureId);
  if (procedure === null) return null;
  return {
    procedureId: procedure.id,
    key: procedure.key,
    name: procedure.name,
    status: procedure.status,
    latestPublishedSemver: procedure.latestPublishedSemver,
    resource: procedureResource(procedure, loadedAt),
  };
}

/** Versions a patch may start from: ones that were published (an artifact exists). */
const PUBLISHED_STATES: ReadonlySet<string> = new Set(['PUBLISHED', 'SUPERSEDED', 'SUSPENDED']);

export type DraftingBaseVersion = {
  readonly versionId: string;
  readonly procedureId: string;
  readonly semver: string;
  readonly published: boolean;
  /** The sources the published manifest pins (empty when it pins none). */
  readonly sources: readonly { readonly sourceId: string; readonly snapshotId: string }[];
};

function manifestSources(manifest: unknown): DraftingBaseVersion['sources'] {
  const sources = (manifest as { sources?: unknown } | null)?.sources;
  if (!Array.isArray(sources)) return [];
  return sources.flatMap((entry: unknown) => {
    const { sourceId, snapshotId } = (entry ?? {}) as Record<string, unknown>;
    return typeof sourceId === 'string' && typeof snapshotId === 'string'
      ? [{ sourceId, snapshotId }]
      : [];
  });
}

export async function readDraftingBaseVersion(
  tx: Tx,
  tenantId: TenantId,
  versionId: string,
): Promise<DraftingBaseVersion | null> {
  const version = await readVersion(tx, tenantId, versionId);
  if (version === null) return null;
  const publication = await readPublication(tx, tenantId, versionId);
  return {
    versionId: version.id,
    procedureId: version.procedureId,
    semver: version.semver,
    published: PUBLISHED_STATES.has(version.state) && publication !== null,
    sources: manifestSources(publication?.manifest ?? null),
  };
}

/** The base version's PDL document, as published. */
export async function readDraftingBaseDocument(
  tx: Tx,
  tenantId: TenantId,
  versionId: string,
): Promise<Record<string, unknown> | null> {
  return readPdlDocument(tx, tenantId, versionId);
}
