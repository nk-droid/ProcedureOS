import { PROCEDURE_VERSION_AGGREGATE } from '@procedureos/contracts';
import type { Instant, Tx, TenantId } from '@procedureos/contracts';
import { DomainRejection, fieldError, tableAggregateLock } from '@procedureos/kernel';
import type { HandlerContext, ResolvedResource } from '@procedureos/kernel';
import { readProcedure } from '../infra/procedure-repository.js';
import { readApprovals, readVersion } from '../infra/version-repository.js';
import type { StoredVersion } from '../infra/version-repository.js';

/* What the version commands share (T09-013, T09-014): the lock, the resource facts, the helpers. */

export const VERSION_LOCK = tableAggregateLock({
  aggregate: PROCEDURE_VERSION_AGGREGATE,
  table: 'public.procedure_versions',
});

/**
 * Facts of the `PROCEDURE_VERSION` kind the SoD rule `AUTHOR_SELF_PUBLISH` reads: the draft's
 * authors, the reviews so far, and whether the review policy asks for independent reviewers.
 */
export async function versionResource(
  tx: Tx,
  tenantId: TenantId,
  version: StoredVersion,
  loadedAt: Instant,
): Promise<ResolvedResource | null> {
  const procedure = await readProcedure(tx, tenantId, version.procedureId);
  if (procedure === null) return null;
  const approvals = await readApprovals(tx, tenantId, version.id);
  return {
    ref: { kind: 'PROCEDURE_VERSION', id: version.id },
    facts: {
      kind: 'PROCEDURE_VERSION',
      procedureId: version.procedureId,
      versionId: version.id,
      ownerAccountIds: [procedure.ownerAccountId],
      draftAuthorAccountIds: version.contributors.map((c) => c.accountId),
      reviews: approvals.map((a) => ({
        reviewerAccountId: a.reviewerAccountId,
        outcome: a.outcome,
      })),
      policies: {
        requireIndependentReview: version.reviewPolicy['requireIndependentReviewer'] === true,
      },
      loadedAt,
      loadedBy: 'procedure',
    },
  };
}

export async function loadVersion(
  tx: Tx,
  tenantId: TenantId,
  versionId: string,
): Promise<StoredVersion> {
  const version = await readVersion(tx, tenantId, versionId);
  if (version === null) throw new DomainRejection('NOT_FOUND', { reason: 'VERSION_NOT_FOUND' });
  return version;
}

/** The revision `expected` named for the version, or `CONFLICT_STALE_REVISION` (S02-DR-020). */
export function lockedVersionRevision(ctx: HandlerContext, versionId: string): number {
  const locked = ctx.locked.get(`${PROCEDURE_VERSION_AGGREGATE}:${versionId}`);
  if (locked === undefined) {
    throw new DomainRejection('CONFLICT_STALE_REVISION', {
      fieldErrors: [fieldError(['expected'], 'STALE')],
      reason: 'VERSION_NOT_EXPECTED',
    });
  }
  return locked.revision;
}

export const stale = (reason: string) =>
  new DomainRejection('CONFLICT_STALE_REVISION', {
    fieldErrors: [fieldError(['expected'], 'STALE')],
    reason,
  });
