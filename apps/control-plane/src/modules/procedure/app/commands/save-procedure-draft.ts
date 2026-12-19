import {
  CanonicalJsonError,
  PROCEDURE_DRAFT_AGGREGATE,
  SaveProcedureDraftPayload,
  SaveProcedureDraftResult,
  evaluatedPrincipalOf,
  formatInstant,
} from '@procedureos/contracts';
import type { SaveProcedureDraftResult as Result } from '@procedureos/contracts';
import { DomainRejection, defineCommand, fieldError } from '@procedureos/kernel';
import type { HandlerResult } from '@procedureos/kernel';
import { z } from 'zod';
import {
  MAX_DOCUMENT_BYTES,
  MAX_DOCUMENT_NODES,
  countNodes,
  documentBytes,
  documentHash,
  retainsRevision,
  schemaVersionOf,
  upsertContributor,
} from '../../domain/draft.js';
import { insertDraftRevision, readDraft, writeDraftSave } from '../../infra/draft-repository.js';
import { readProcedure } from '../../infra/procedure-repository.js';
import {
  assertOpen,
  documentFromText,
  draftResource,
  lockedDraftRevision,
} from '../draft-support.js';

const SaveDraftAudit = z.object({
  draftId: SaveProcedureDraftPayload.shape.draftId,
  saveKind: SaveProcedureDraftPayload.shape.saveKind,
});

const invalid = (path: string[], code: string, reason: string) =>
  new DomainRejection('VALIDATION_FAILED', {
    fieldErrors: [fieldError(['payload', ...path], `CUSTOM:${code}`)],
    reason,
  });

/**
 * `saveProcedureDraft` (S09 design §5.3, T09-007; S09-DR-010..015, 017): replaces the document of
 * an open draft at the revision `expected` names. The document is kept as sent: it is hashed in
 * JCS form and stored verbatim, never parsed back through a schema that would drop unknown fields.
 * Saved as `yamlText` alone, the text is parsed here and text that does not parse is refused.
 * It need not compile (S09-AC-005). Past the limits, with another key, or with `yamlValid: false`
 * and a changed document, the save is `VALIDATION_FAILED`. Every kind but `AUTOSAVE` keeps a
 * revision snapshot.
 */
export function saveProcedureDraftCommand() {
  return defineCommand({
    name: 'saveProcedureDraft',
    payload: SaveProcedureDraftPayload,
    result: SaveProcedureDraftResult,
    permission: 'procedure.author',
    readPermission: 'procedure.read',
    requireExpected: true,
    auditPayload: SaveDraftAudit,
    auditRefs: (payload) => ({ subjects: [{ type: 'procedure_draft', id: payload.draftId }] }),

    async resource(tx, { draftId }, ctx) {
      const draft = await readDraft(tx, ctx.tenantId, draftId);
      if (draft === null) return null;
      const procedure = await readProcedure(tx, ctx.tenantId, draft.procedureId);
      return procedure === null ? null : draftResource(draft, procedure, ctx.receivedAt);
    },

    async handler(ctx, payload): Promise<HandlerResult<Result>> {
      const { trusted } = ctx;
      const tenantId = trusted.tenantId;
      const revision = lockedDraftRevision(ctx, payload.draftId);
      const draft = await readDraft(ctx.tx, tenantId, payload.draftId);
      if (draft === null) throw new DomainRejection('NOT_FOUND', { reason: 'DRAFT_NOT_FOUND' });
      assertOpen(draft);
      const procedure = await readProcedure(ctx.tx, tenantId, draft.procedureId);
      if (procedure === null)
        throw new DomainRejection('NOT_FOUND', { reason: 'PROCEDURE_NOT_FOUND' });

      // The author may save the edited text alone (the web's draft editor).
      const document =
        payload.document ??
        (payload.yamlText === undefined ? undefined : documentFromText(payload.yamlText));
      if (document === undefined) {
        throw new DomainRejection('VALIDATION_FAILED', {
          fieldErrors: [fieldError(['payload', 'document'], 'REQUIRED')],
          reason: 'DOCUMENT_REQUIRED',
        });
      }
      if (document['key'] !== procedure.key) {
        throw invalid(['document', 'key'], 'KEY_MISMATCH', 'DOCUMENT_KEY_MISMATCH');
      }
      if (countNodes(document) > MAX_DOCUMENT_NODES) {
        throw invalid(['document'], 'TOO_MANY_NODES', 'DOCUMENT_TOO_MANY_NODES');
      }
      let hash: string;
      try {
        if (documentBytes(document) > MAX_DOCUMENT_BYTES) {
          throw invalid(['document'], 'DOCUMENT_TOO_LARGE', 'DOCUMENT_TOO_LARGE');
        }
        hash = documentHash(document);
      } catch (error) {
        if (error instanceof CanonicalJsonError) {
          throw invalid(['document'], 'NOT_CANONICALIZABLE', 'DOCUMENT_NOT_CANONICALIZABLE');
        }
        throw error;
      }
      const yamlValid = payload.yamlValid ?? true;
      if (!yamlValid && hash !== draft.documentHash) {
        throw invalid(
          ['document'],
          'YAML_INVALID_DOCUMENT_CHANGED',
          'YAML_INVALID_DOCUMENT_CHANGED',
        );
      }

      const accountId =
        trusted.principal.type === 'USER' ? trusted.principal.accountId : trusted.principal.type;
      const next = revision + 1;
      const written = await writeDraftSave(
        ctx.tx,
        tenantId,
        draft.id,
        revision,
        {
          document,
          documentHash: hash,
          yamlText: payload.yamlText ?? (yamlValid ? null : draft.yamlText),
          yamlValid,
          schemaVersion: schemaVersionOf(document),
          nodeCount: countNodes(document),
          contributors: upsertContributor(draft.contributors, accountId, ctx.now),
          sourceSnapshotIds: payload.sourceSnapshotIds,
          savedBy: evaluatedPrincipalOf(trusted.principal),
          saveKind: payload.saveKind,
        },
        ctx.now,
      );
      if (!written) {
        throw new DomainRejection('CONFLICT_STALE_REVISION', {
          fieldErrors: [fieldError(['expected'], 'STALE')],
          reason: 'DRAFT_REVISION_STALE',
        });
      }

      let revisionSnapshotId: string | undefined;
      if (retainsRevision(payload.saveKind)) {
        revisionSnapshotId = ctx.ids.nextAt('drv', ctx.now);
        await insertDraftRevision(ctx.tx, tenantId, {
          id: revisionSnapshotId,
          draftId: draft.id,
          draftRevision: next,
          kind: payload.saveKind,
          document,
          documentHash: hash,
          yamlText: payload.yamlText ?? null,
          savedBy: evaluatedPrincipalOf(trusted.principal),
          editSessionId: payload.editSessionId ?? null,
          now: ctx.now,
        });
      }
      ctx.transition({
        aggregate: { type: PROCEDURE_DRAFT_AGGREGATE, id: draft.id },
        before: { state: 'OPEN', revision },
        after: { state: 'OPEN', revision: next },
        refs: {
          procedureId: procedure.id as `prc_${string}`,
          subjects: [{ type: 'procedure_draft', id: draft.id }],
        },
      });
      return {
        result: {
          draftId: draft.id as Result['draftId'],
          revision: next,
          documentHash: hash,
          savedAt: formatInstant(new Date(ctx.now)),
          ...(revisionSnapshotId === undefined
            ? {}
            : {
                revisionSnapshotId: revisionSnapshotId as NonNullable<Result['revisionSnapshotId']>,
              }),
        },
        revisions: { [`${PROCEDURE_DRAFT_AGGREGATE}:${draft.id}`]: next },
      };
    },
  });
}
