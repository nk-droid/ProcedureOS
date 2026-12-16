import type { TenantId, Tx } from '@procedureos/contracts';
import { moduleDb } from '@procedureos/kernel';
import type { ProcedureTables } from './schema.js';

const db = (tx: Tx) => moduleDb<ProcedureTables>(tx);

export type ListedVersion = {
  readonly id: string;
  readonly semver: string;
  readonly state: string;
  readonly candidateHash: string;
  readonly artifactHash: string | null;
  readonly irHash: string;
  readonly submittedBy: string;
  readonly releaseNotes: string;
  readonly submittedAt: Date;
  readonly effectiveFrom: Date | null;
  readonly publishedAt: Date | null;
  readonly publishedBy: string | null;
  readonly draftId: string;
  readonly draftRevision: number;
  readonly compilationId: string;
  readonly minApprovals: number;
  readonly countedApprovals: number;
};

/** A procedure's versions, newest semver first, with their counted approvals (T09-013). */
export async function listVersionsOf(
  tx: Tx,
  tenantId: TenantId,
  procedureId: string,
): Promise<ListedVersion[]> {
  const rows = await db(tx)
    .selectFrom('procedure_versions')
    .select([
      'id',
      'semver',
      'state',
      'candidate_hash',
      'artifact_hash',
      'ir_hash',
      'submitted_by',
      'release_notes',
      'submitted_at',
      'effective_from',
      'published_at',
      'published_by',
      'draft_id',
      'draft_revision',
      'compilation_id',
      'review_policy',
    ])
    .where('tenant_id', '=', tenantId)
    .where('procedure_id', '=', procedureId)
    .orderBy('semver_sort', 'desc')
    .execute();
  if (rows.length === 0) return [];
  const approvals = await db(tx)
    .selectFrom('procedure_approvals')
    .select(['version_id', 'candidate_hash'])
    .where('tenant_id', '=', tenantId)
    .where('outcome', '=', 'APPROVE')
    .where('counted', '=', true)
    .where(
      'version_id',
      'in',
      rows.map((r) => r.id),
    )
    .execute();
  return rows.map((r) => {
    const policy = r.review_policy as { minApprovals?: unknown } | null;
    return {
      id: r.id,
      semver: r.semver,
      state: r.state,
      candidateHash: r.candidate_hash,
      artifactHash: r.artifact_hash,
      irHash: r.ir_hash,
      submittedBy: r.submitted_by,
      releaseNotes: r.release_notes,
      submittedAt: r.submitted_at,
      effectiveFrom: r.effective_from,
      publishedAt: r.published_at,
      publishedBy: r.published_by,
      draftId: r.draft_id,
      draftRevision: Number(r.draft_revision),
      compilationId: r.compilation_id,
      minApprovals:
        typeof policy?.minApprovals === 'number' && policy.minApprovals >= 1
          ? policy.minApprovals
          : 1,
      countedApprovals: approvals.filter(
        (a) => a.version_id === r.id && a.candidate_hash === r.candidate_hash,
      ).length,
    };
  });
}
