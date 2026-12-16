import {
  ArchiveProcedurePayload,
  ArchiveProcedureResult,
  PROCEDURE_AGGREGATE,
} from '@procedureos/contracts';
import type { ArchiveProcedureResult as Result } from '@procedureos/contracts';
import { DomainRejection, defineCommand, fieldError } from '@procedureos/kernel';
import type { HandlerResult } from '@procedureos/kernel';
import {
  abandonOpenDrafts,
  countGoverningVersions,
  readProcedure,
  writeProcedure,
} from '../../infra/procedure-repository.js';
import { lockedProcedureRevision, procedureResource } from '../catalog.js';

/**
 * `archiveProcedure` (S09 design §4.1, T09-006; S09-DR-005, E-29): the procedure becomes
 * read-only and leaves selection. `procedure.own`, `expected` names the procedure. A version in
 * review, approved or published refuses (`PRECONDITION_FAILED`, `ACTIVE_VERSIONS`); open drafts
 * are abandoned in the same transaction. An archived procedure cannot be archived again.
 */
export function archiveProcedureCommand() {
  return defineCommand({
    name: 'archiveProcedure',
    payload: ArchiveProcedurePayload,
    result: ArchiveProcedureResult,
    permission: 'procedure.own',
    readPermission: 'procedure.read',
    requireExpected: true,
    auditPayload: ArchiveProcedurePayload,
    auditRefs: (payload) => ({ procedureId: payload.procedureId }),

    async resource(tx, { procedureId }, ctx) {
      const procedure = await readProcedure(tx, ctx.tenantId, procedureId);
      return procedure === null ? null : procedureResource(procedure, ctx.receivedAt);
    },

    async handler(ctx, { procedureId }): Promise<HandlerResult<Result>> {
      const tenantId = ctx.trusted.tenantId;
      const revision = lockedProcedureRevision(ctx, procedureId);
      const procedure = await readProcedure(ctx.tx, tenantId, procedureId);
      if (procedure === null)
        throw new DomainRejection('NOT_FOUND', { reason: 'PROCEDURE_NOT_FOUND' });
      if (procedure.status === 'ARCHIVED') {
        throw new DomainRejection('PRECONDITION_FAILED', {
          fieldErrors: [fieldError(['payload', 'procedureId'], 'CUSTOM:PROCEDURE_ARCHIVED')],
          reason: 'PROCEDURE_ARCHIVED',
        });
      }
      if ((await countGoverningVersions(ctx.tx, tenantId, procedureId)) > 0) {
        throw new DomainRejection('PRECONDITION_FAILED', {
          fieldErrors: [fieldError(['payload', 'procedureId'], 'CUSTOM:ACTIVE_VERSIONS')],
          reason: 'ACTIVE_VERSIONS',
        });
      }
      const abandonedDraftCount = await abandonOpenDrafts(ctx.tx, tenantId, procedureId, ctx.now);
      const written = await writeProcedure(ctx.tx, tenantId, procedureId, {
        revision,
        values: { status: 'ARCHIVED' },
        now: ctx.now,
      });
      if (!written) {
        throw new DomainRejection('CONFLICT_STALE_REVISION', {
          fieldErrors: [fieldError(['expected'], 'STALE')],
          reason: 'PROCEDURE_REVISION_STALE',
        });
      }
      const next = revision + 1;
      ctx.transition({
        aggregate: { type: PROCEDURE_AGGREGATE, id: procedureId },
        before: { state: 'ACTIVE', revision },
        after: { state: 'ARCHIVED', revision: next },
        refs: { procedureId },
      });
      return {
        result: { procedureId, revision: next, abandonedDraftCount },
        revisions: { [`${PROCEDURE_AGGREGATE}:${procedureId}`]: next },
      };
    },
  });
}
