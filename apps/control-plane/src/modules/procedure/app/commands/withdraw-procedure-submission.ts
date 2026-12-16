import {
  PROCEDURE_DRAFT_AGGREGATE,
  PROCEDURE_VERSION_AGGREGATE,
  ProcedureSubmissionWithdrawn,
  WithdrawProcedureSubmissionPayload,
  WithdrawProcedureSubmissionResult,
} from '@procedureos/contracts';
import type { WithdrawProcedureSubmissionResult as Result } from '@procedureos/contracts';
import { defineCommand } from '@procedureos/kernel';
import type { HandlerResult } from '@procedureos/kernel';
import { z } from 'zod';
import { assertTransition } from '../../domain/lifecycle.js';
import type { VersionState } from '../../domain/lifecycle.js';
import { requireUserPrincipal } from '../../domain/principal-policy.js';
import { writeDraftStatus } from '../../infra/draft-repository.js';
import {
  readReviews,
  readVersion,
  writeReviewStatus,
  writeVersionState,
} from '../../infra/version-repository.js';
import { loadVersion, stale, versionResource } from '../version-support.js';

const WithdrawAudit = z.object({ versionId: WithdrawProcedureSubmissionPayload.shape.versionId });

/**
 * `withdrawProcedureSubmission` (S09 design §4.1, T09-014): the owner takes a candidate back from
 * review. The candidate returns to `DRAFT` (`WITHDRAWN`), its open reviews are withdrawn and the
 * draft is editable again. A candidate already past `APPROVED` cannot be withdrawn
 * (`PRECONDITION_FAILED(INVALID_TRANSITION)`).
 */
export function withdrawProcedureSubmissionCommand() {
  return defineCommand({
    name: 'withdrawProcedureSubmission',
    payload: WithdrawProcedureSubmissionPayload,
    result: WithdrawProcedureSubmissionResult,
    permission: 'procedure.own',
    readPermission: 'procedure.read',
    auditPayload: WithdrawAudit,
    auditRefs: (payload) => ({ procedureVersionId: payload.versionId }),

    async resource(tx, { versionId }, ctx) {
      const version = await readVersion(tx, ctx.tenantId, versionId);
      return version === null ? null : versionResource(tx, ctx.tenantId, version, ctx.receivedAt);
    },

    async handler(ctx, payload): Promise<HandlerResult<Result>> {
      const tenantId = ctx.trusted.tenantId;
      requireUserPrincipal(ctx.trusted);
      const lockedVersion = await ctx.lock(PROCEDURE_VERSION_AGGREGATE, payload.versionId);
      const version = await loadVersion(ctx.tx, tenantId, payload.versionId);
      const from = version.state as VersionState;
      assertTransition(from, 'DRAFT');
      const draft = await ctx.lock(PROCEDURE_DRAFT_AGGREGATE, version.draftId);
      if (
        !(await writeVersionState(
          ctx.tx,
          tenantId,
          version.id,
          lockedVersion.revision,
          { state: 'DRAFT', returnedReason: 'WITHDRAWN' },
          ctx.now,
        ))
      ) {
        throw stale('VERSION_REVISION_STALE');
      }
      for (const review of await readReviews(ctx.tx, tenantId, version.id)) {
        if (review.status === 'PENDING') {
          await writeReviewStatus(
            ctx.tx,
            tenantId,
            review.id,
            review.revision,
            { status: 'WITHDRAWN' },
            ctx.now,
          );
        }
      }
      if (
        !(await writeDraftStatus(
          ctx.tx,
          tenantId,
          version.draftId,
          draft.revision,
          { status: 'OPEN', candidateVersionId: null },
          ctx.now,
        ))
      ) {
        throw stale('DRAFT_REVISION_STALE');
      }
      const refs = {
        procedureId: version.procedureId as `prc_${string}`,
        procedureVersionId: version.id as `pv_${string}`,
      };
      ctx.transition({
        aggregate: { type: PROCEDURE_VERSION_AGGREGATE, id: version.id },
        before: { state: from, revision: lockedVersion.revision },
        after: { state: 'DRAFT', revision: lockedVersion.revision + 1 },
        refs,
      });
      ctx.transition({
        aggregate: { type: PROCEDURE_DRAFT_AGGREGATE, id: version.draftId },
        before: { state: 'LOCKED_IN_REVIEW', revision: draft.revision },
        after: { state: 'OPEN', revision: draft.revision + 1 },
        refs: { procedureId: refs.procedureId },
      });
      ctx.emit({
        eventType: ProcedureSubmissionWithdrawn.type,
        schemaVersion: ProcedureSubmissionWithdrawn.schemaVersion,
        aggregate: {
          type: PROCEDURE_VERSION_AGGREGATE,
          id: version.id,
          revision: lockedVersion.revision + 1,
        },
        data: {
          procedureId: version.procedureId,
          versionId: version.id,
          hash: version.candidateHash,
        },
      });
      return {
        result: {
          versionId: version.id as Result['versionId'],
          draftId: version.draftId as Result['draftId'],
          state: 'DRAFT',
        },
        revisions: {
          [`${PROCEDURE_VERSION_AGGREGATE}:${version.id}`]: lockedVersion.revision + 1,
          [`${PROCEDURE_DRAFT_AGGREGATE}:${version.draftId}`]: draft.revision + 1,
        },
      };
    },
  });
}
