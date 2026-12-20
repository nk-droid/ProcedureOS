import {
  PROCEDURE_DRAFT_AGGREGATE,
  PROCEDURE_VERSION_AGGREGATE,
  ProcedureReviewRecorded,
  RecordProcedureReviewPayload,
  RecordProcedureReviewResult,
  formatInstant,
} from '@procedureos/contracts';
import type { RecordProcedureReviewResult as Result, ReviewPolicy } from '@procedureos/contracts';
import { DomainRejection, defineCommand, fieldError } from '@procedureos/kernel';
import type { HandlerResult } from '@procedureos/kernel';
import { z } from 'zod';
import { assertTransition } from '../../domain/lifecycle.js';
import type { VersionState } from '../../domain/lifecycle.js';
import { requireUserPrincipal } from '../../domain/principal-policy.js';
import { independenceOf, isCounted, policyProgress } from '../../domain/review.js';
import { writeDraftStatus } from '../../infra/draft-repository.js';
import {
  insertApproval,
  insertReview,
  readApprovals,
  readReviews,
  writeReviewStatus,
  writeVersionState,
} from '../../infra/version-repository.js';
import type { AuthorizationPort } from '../../ports/authorization.js';
import { loadVersion, stale, versionResource } from '../version-support.js';
import { readVersion } from '../../infra/version-repository.js';

export type ReviewDeps = { readonly authorization?: AuthorizationPort | undefined };

const ReviewAudit = z.object({
  versionId: RecordProcedureReviewPayload.shape.versionId,
  candidateHash: RecordProcedureReviewPayload.shape.candidateHash,
  outcome: RecordProcedureReviewPayload.shape.outcome,
});

/**
 * `recordProcedureReview` (S09 design §5.4, T09-014; S09-DR-023..029): a reviewer's decision on the
 * exact candidate named by hash. The decision is recorded `INDEPENDENT` or `CONTRIBUTOR` and counts
 * only when the policy allows; enough counted approvals (and the required reviewer roles) move the
 * candidate to `APPROVED`; a rejection or a change request returns it to `DRAFT` and reopens the
 * draft. Repeating the same decision is answered again; a different one is
 * `PRECONDITION_FAILED(REVIEW_ALREADY_RECORDED)`. `procedure.review` is controlled, and the
 * author-self-publish SoD rule applies to the reviewer.
 */
export function recordProcedureReviewCommand(deps: ReviewDeps = {}) {
  return defineCommand({
    name: 'recordProcedureReview',
    payload: RecordProcedureReviewPayload,
    result: RecordProcedureReviewResult,
    permission: 'procedure.review',
    readPermission: 'procedure.read',
    auditPayload: ReviewAudit,
    auditRefs: (payload) => ({ procedureVersionId: payload.versionId }),

    async resource(tx, { versionId }, ctx) {
      const version = await readVersion(tx, ctx.tenantId, versionId);
      return version === null ? null : versionResource(tx, ctx.tenantId, version, ctx.receivedAt);
    },

    async handler(ctx, payload): Promise<HandlerResult<Result>> {
      const { trusted } = ctx;
      const tenantId = trusted.tenantId;
      const reviewer = requireUserPrincipal(trusted);
      const lockedVersion = await ctx.lock(PROCEDURE_VERSION_AGGREGATE, payload.versionId);
      const version = await loadVersion(ctx.tx, tenantId, payload.versionId);
      if (version.state !== 'IN_REVIEW' && version.state !== 'APPROVED') {
        throw new DomainRejection('PRECONDITION_FAILED', {
          fieldErrors: [fieldError(['payload', 'versionId'], 'CUSTOM:INVALID_TRANSITION')],
          reason: `INVALID_TRANSITION:${version.state}`,
        });
      }
      if (payload.candidateHash !== version.candidateHash) {
        throw new DomainRejection('CONFLICT_STALE_REVISION', {
          fieldErrors: [fieldError(['payload', 'candidateHash'], 'STALE')],
          reason: 'CANDIDATE_HASH_MISMATCH',
        });
      }
      const policy = version.reviewPolicy as unknown as ReviewPolicy;
      const approvals = await readApprovals(ctx.tx, tenantId, version.id);
      const reviews = await readReviews(ctx.tx, tenantId, version.id);

      const existing = approvals.find((a) => a.reviewerAccountId === reviewer);
      if (existing !== undefined) {
        if (existing.outcome !== payload.outcome) {
          throw new DomainRejection('PRECONDITION_FAILED', {
            fieldErrors: [fieldError(['payload', 'outcome'], 'CUSTOM:REVIEW_ALREADY_RECORDED')],
            reason: 'REVIEW_ALREADY_RECORDED',
          });
        }
        const progress = policyProgress(policy, approvals);
        return {
          result: {
            approvalId: existing.id as Result['approvalId'],
            counted: existing.counted,
            independence: existing.independence,
            versionState: version.state,
            policyProgress: {
              counted: progress.counted,
              required: progress.required,
              missingRoleKeys: progress.missingRoleKeys,
            },
          },
          revisions: {},
        };
      }

      const independence = independenceOf(
        reviewer,
        version.contributors.map((c) => c.accountId),
      );
      const counted = isCounted(payload.outcome, independence, policy);
      const roleKeys: string[] = [];
      if (policy.requiredReviewerRoleKeys.length > 0) {
        if (deps.authorization === undefined) {
          throw new DomainRejection('DEPENDENCY_UNAVAILABLE', { reason: 'ROLE_LOOKUP_NOT_WIRED' });
        }
        for (const roleKey of policy.requiredReviewerRoleKeys) {
          try {
            if (
              await deps.authorization.hasRoleMapping(trusted, reviewer, roleKey, ctx.now, ctx.tx)
            ) {
              roleKeys.push(roleKey);
            }
          } catch {
            throw new DomainRejection('DEPENDENCY_UNAVAILABLE', { reason: 'ROLE_LOOKUP_FAILED' });
          }
        }
      }

      let review = reviews.find((r) => r.reviewerAccountId === reviewer);
      if (review === undefined) {
        const id = ctx.ids.nextAt('prv', ctx.now);
        await insertReview(ctx.tx, tenantId, {
          id,
          versionId: version.id,
          reviewerAccountId: reviewer,
          requestedBy: null,
          candidateHash: version.candidateHash,
          now: ctx.now,
        });
        review = {
          id,
          reviewerAccountId: reviewer,
          status: 'PENDING',
          candidateHash: version.candidateHash,
          decisionApprovalId: null,
          revision: 1,
        };
      }
      const approvalId = ctx.ids.nextAt('pap', ctx.now);
      await insertApproval(ctx.tx, tenantId, {
        id: approvalId,
        versionId: version.id,
        reviewId: review.id,
        reviewerAccountId: reviewer,
        outcome: payload.outcome,
        candidateHash: version.candidateHash,
        rationale: payload.rationale ?? null,
        independence,
        counted,
        reviewerRoleKeys: roleKeys,
        authzDecisionId: trusted.correlationId,
        authzPolicyVersion: ctx.authz?.policyVersionId ?? 'unknown',
        now: ctx.now,
      });
      const decidedAt = formatInstant(new Date(ctx.now));
      await writeReviewStatus(
        ctx.tx,
        tenantId,
        review.id,
        review.revision,
        {
          status: 'DECIDED',
          approvalId,
          annotations: (payload.annotations ?? []).map((annotation, index) => ({
            ...annotation,
            id: `${approvalId}-${String(index + 1)}`,
            createdAt: decidedAt,
          })),
        },
        ctx.now,
      );

      const progress = policyProgress(policy, [
        ...approvals,
        { counted, reviewerRoleKeys: roleKeys },
      ]);
      let state = version.state as VersionState;
      const revisions: Record<string, number> = {};
      if (payload.outcome !== 'APPROVE') {
        const draft = await ctx.lock(PROCEDURE_DRAFT_AGGREGATE, version.draftId);
        assertTransition(state, 'DRAFT');
        if (
          !(await writeVersionState(
            ctx.tx,
            tenantId,
            version.id,
            lockedVersion.revision,
            {
              state: 'DRAFT',
              returnedReason: payload.outcome === 'REJECT' ? 'REJECTED' : 'CHANGES_REQUESTED',
            },
            ctx.now,
          ))
        ) {
          throw stale('VERSION_REVISION_STALE');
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
        ctx.transition({
          aggregate: { type: PROCEDURE_DRAFT_AGGREGATE, id: version.draftId },
          before: { state: 'LOCKED_IN_REVIEW', revision: draft.revision },
          after: { state: 'OPEN', revision: draft.revision + 1 },
          refs: { procedureId: version.procedureId as `prc_${string}` },
        });
        revisions[`${PROCEDURE_DRAFT_AGGREGATE}:${version.draftId}`] = draft.revision + 1;
        state = 'DRAFT';
      } else if (progress.satisfied && state === 'IN_REVIEW') {
        assertTransition(state, 'APPROVED');
        if (
          !(await writeVersionState(
            ctx.tx,
            tenantId,
            version.id,
            lockedVersion.revision,
            { state: 'APPROVED', approvedAt: ctx.now },
            ctx.now,
          ))
        ) {
          throw stale('VERSION_REVISION_STALE');
        }
        state = 'APPROVED';
      }
      if (state !== (version.state as VersionState)) {
        ctx.transition({
          aggregate: { type: PROCEDURE_VERSION_AGGREGATE, id: version.id },
          before: { state: version.state, revision: lockedVersion.revision },
          after: { state, revision: lockedVersion.revision + 1 },
          refs: {
            procedureId: version.procedureId as `prc_${string}`,
            procedureVersionId: version.id as `pv_${string}`,
          },
        });
        revisions[`${PROCEDURE_VERSION_AGGREGATE}:${version.id}`] = lockedVersion.revision + 1;
      }
      ctx.emit({
        eventType: ProcedureReviewRecorded.type,
        schemaVersion: ProcedureReviewRecorded.schemaVersion,
        aggregate: {
          type: PROCEDURE_VERSION_AGGREGATE,
          id: version.id,
          revision: lockedVersion.revision + (state === version.state ? 0 : 1),
        },
        data: {
          procedureId: version.procedureId,
          versionId: version.id,
          hash: version.candidateHash,
          outcome: payload.outcome,
          counted,
          versionState: state,
        },
      });
      return {
        result: {
          approvalId: approvalId,
          counted,
          independence,
          versionState: state,
          policyProgress: {
            counted: progress.counted,
            required: progress.required,
            missingRoleKeys: progress.missingRoleKeys,
          },
        },
        revisions,
      };
    },
  });
}
