import {
  COMPILER_DIAGNOSTICS_PAGE,
  DraftCompiled,
  ValidateProcedurePayload,
  ValidateProcedureResult,
} from '@procedureos/contracts';
import type { ValidateProcedureResult as Result } from '@procedureos/contracts';
import { DomainRejection, defineCommand, fieldError } from '@procedureos/kernel';
import type { HandlerResult } from '@procedureos/kernel';
import type { DraftDocumentReader } from '../../ports.js';
import type { CompilerService } from '../../services/compile-service.js';
import { summaryOf } from '../views.js';

export type ValidateProcedureDeps = {
  readonly drafts: DraftDocumentReader;
  /** Without it the command is `DEPENDENCY_UNAVAILABLE`. */
  readonly service?: CompilerService;
};

/**
 * `validateProcedure` (S06 design §4.9, §5.4; T06-036): compiles a draft at the revision the
 * caller saw and stores the result once per dedupe key, with its audit row and `DraftCompiled`
 * in the same transaction. Compiling never changes the draft, so `expected` is not required; a
 * newer draft revision is `CONFLICT_STALE_REVISION`.
 */
export function validateProcedureCommand(deps: ValidateProcedureDeps) {
  return defineCommand({
    name: 'validateProcedure',
    payload: ValidateProcedurePayload,
    result: ValidateProcedureResult,
    permission: 'procedure.author',
    readPermission: 'procedure.read',
    allowedPrincipals: ['USER', 'AGENT_ON_BEHALF_OF_USER'],
    auditRefs: (payload, result) => ({
      ...(result.procedureId === null ? {} : { procedureId: result.procedureId }),
      subjects: [
        { type: 'procedure_draft', id: payload.draftId },
        { type: 'compilation', id: result.compilationId },
      ],
    }),

    async resource(tx, { draftId }, ctx) {
      const draft = await deps.drafts.readDraftDocument(tx, ctx.tenantId, draftId, ctx.receivedAt);
      return draft?.resource ?? null;
    },

    async handler(ctx, payload): Promise<HandlerResult<Result>> {
      const { trusted } = ctx;
      const draft = await deps.drafts.readDraftDocument(
        ctx.tx,
        trusted.tenantId,
        payload.draftId,
        ctx.now,
      );
      if (draft === null) throw new DomainRejection('NOT_FOUND', { reason: 'DRAFT_NOT_FOUND' });
      if (draft.revision !== payload.expectedDraftRevision) {
        throw new DomainRejection('CONFLICT_STALE_REVISION', {
          fieldErrors: [fieldError(['payload', 'expectedDraftRevision'], 'STALE')],
          reason: 'DRAFT_REVISION_STALE',
        });
      }
      if (deps.service === undefined) {
        throw new DomainRejection('DEPENDENCY_UNAVAILABLE', { reason: 'COMPILER_NOT_WIRED' });
      }
      const { compilation, deduplicated } = await deps.service.compileInTx(
        ctx.tx,
        trusted,
        {
          document: draft.document,
          purpose: 'DRAFT',
          draft: {
            draftId: draft.draftId,
            procedureId: draft.procedureId,
            revision: draft.revision,
          },
          ...(payload.options?.features === undefined
            ? {}
            : { features: payload.options.features }),
        },
        ctx.now,
      );
      if (!deduplicated) {
        ctx.emit({
          eventType: DraftCompiled.type,
          schemaVersion: DraftCompiled.schemaVersion,
          aggregate: { type: 'procedure_draft', id: draft.draftId, revision: draft.revision },
          data: {
            draftId: draft.draftId,
            compilationId: compilation.id,
            errorCount: compilation.counts.error,
            hash: compilation.irHash,
            draftRevision: draft.revision,
            procedureId: draft.procedureId,
            purpose: 'DRAFT',
            status: compilation.status,
            warningCount: compilation.counts.warning,
            semanticHash: compilation.semanticHash,
            compilerVersion: compilation.compilerVersion,
            extractionRunId: null,
          },
        });
      }
      return {
        result: {
          ...summaryOf(compilation, deduplicated),
          diagnostics: compilation.diagnostics.slice(0, COMPILER_DIAGNOSTICS_PAGE),
          diagnosticsTotal: compilation.diagnosticsTotal,
        },
        revisions: {},
      };
    },
  });
}
