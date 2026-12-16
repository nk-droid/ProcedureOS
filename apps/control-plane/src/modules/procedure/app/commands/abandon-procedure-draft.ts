import {
  AbandonProcedureDraftPayload,
  AbandonProcedureDraftResult,
  PROCEDURE_DRAFT_AGGREGATE,
} from '@procedureos/contracts';
import type { AbandonProcedureDraftResult as Result } from '@procedureos/contracts';
import { DomainRejection, defineCommand, fieldError } from '@procedureos/kernel';
import type { HandlerResult } from '@procedureos/kernel';
import { readDraft, writeDraftStatus } from '../../infra/draft-repository.js';
import { readProcedure } from '../../infra/procedure-repository.js';
import { assertOpen, draftResource, lockedDraftRevision } from '../draft-support.js';

/**
 * `abandonProcedureDraft` (S09 design §4.1, T09-007): closes an open draft for good. A draft in
 * review is withdrawn first (`DRAFT_LOCKED`); a closed or abandoned one is `DRAFT_CLOSED`.
 */
export function abandonProcedureDraftCommand() {
  return defineCommand({
    name: 'abandonProcedureDraft',
    payload: AbandonProcedureDraftPayload,
    result: AbandonProcedureDraftResult,
    permission: 'procedure.author',
    readPermission: 'procedure.read',
    requireExpected: true,
    auditRefs: (payload) => ({ subjects: [{ type: 'procedure_draft', id: payload.draftId }] }),

    async resource(tx, { draftId }, ctx) {
      const draft = await readDraft(tx, ctx.tenantId, draftId);
      if (draft === null) return null;
      const procedure = await readProcedure(tx, ctx.tenantId, draft.procedureId);
      return procedure === null ? null : draftResource(draft, procedure, ctx.receivedAt);
    },

    async handler(ctx, { draftId }): Promise<HandlerResult<Result>> {
      const tenantId = ctx.trusted.tenantId;
      const revision = lockedDraftRevision(ctx, draftId);
      const draft = await readDraft(ctx.tx, tenantId, draftId);
      if (draft === null) throw new DomainRejection('NOT_FOUND', { reason: 'DRAFT_NOT_FOUND' });
      assertOpen(draft);
      const written = await writeDraftStatus(
        ctx.tx,
        tenantId,
        draftId,
        revision,
        { status: 'ABANDONED' },
        ctx.now,
      );
      if (!written) {
        throw new DomainRejection('CONFLICT_STALE_REVISION', {
          fieldErrors: [fieldError(['expected'], 'STALE')],
          reason: 'DRAFT_REVISION_STALE',
        });
      }
      ctx.transition({
        aggregate: { type: PROCEDURE_DRAFT_AGGREGATE, id: draftId },
        before: { state: 'OPEN', revision },
        after: { state: 'ABANDONED', revision: revision + 1 },
        refs: {
          procedureId: draft.procedureId as `prc_${string}`,
          subjects: [{ type: 'procedure_draft', id: draftId }],
        },
      });
      return {
        result: { draftId: draftId, status: 'ABANDONED' },
        revisions: { [`${PROCEDURE_DRAFT_AGGREGATE}:${draftId}`]: revision + 1 },
      };
    },
  });
}
