import { zSha256 } from '@procedureos/contracts';
import type { ClauseRef, SnapshotRef, SnpId, SrcId, TenantId, Tx } from '@procedureos/contracts';
import { findClauses, findSnapshot } from '../infra/source-repository.js';
import { clauseRef } from './queries/views.js';

/**
 * In-process reads for other modules (S04 design §4.4 `SourceService`; S05, S07, S09): references
 * only, with no page text, so no viewer re-check applies. Text goes through the queries.
 */
export async function readSnapshotRef(
  tx: Tx,
  tenantId: TenantId,
  snapshotId: string,
): Promise<SnapshotRef | null> {
  const row = await findSnapshot(tx, tenantId, snapshotId);
  if (row === null) return null;
  return {
    snapshotId: row.id as SnpId,
    sourceId: row.source_id as SrcId,
    sourceVersion: row.source_version,
    contentHash: zSha256.parse(row.content_hash),
    ...(row.url === null ? {} : { url: row.url }),
  };
}

/** The clauses found among `clauseIds`, ordered by ID; unknown IDs are left out. */
export async function readClauseRefs(
  tx: Tx,
  tenantId: TenantId,
  clauseIds: readonly string[],
): Promise<ClauseRef[]> {
  return (await findClauses(tx, tenantId, clauseIds)).map(clauseRef);
}
