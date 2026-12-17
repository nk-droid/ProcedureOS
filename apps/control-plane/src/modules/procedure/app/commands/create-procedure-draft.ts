import {
  CreateProcedureDraftPayload,
  CreateProcedureDraftResult,
  PROCEDURE_DRAFT_AGGREGATE,
  evaluatedPrincipalOf,
} from '@procedureos/contracts';
import type { CreateProcedureDraftResult as Result } from '@procedureos/contracts';
import { CanonicalJsonError } from '@procedureos/contracts';
import { DomainRejection, defineCommand, fieldError } from '@procedureos/kernel';
import { parsePdl } from '@procedureos/pdl';
import type { HandlerResult } from '@procedureos/kernel';
import { z } from 'zod';
import {
  DEFAULT_SCHEMA_VERSION,
  MAX_DOCUMENT_BYTES,
  MAX_DOCUMENT_NODES,
  MAX_OPEN_DRAFTS,
  countNodes,
  documentBytes,
  documentHash,
  emptyDocument,
  schemaVersionOf,
  upsertContributor,
} from '../../domain/draft.js';
import { countOpenDrafts, insertDraft } from '../../infra/draft-repository.js';
import { readProcedure } from '../../infra/procedure-repository.js';
import { versionBelongsTo } from '../../infra/version-repository.js';
import { procedureResource } from '../catalog.js';

const CreateDraftAudit = z.object({
  procedureId: CreateProcedureDraftPayload.shape.procedureId,
  origin: CreateProcedureDraftPayload.shape.origin,
  originRef: CreateProcedureDraftPayload.shape.originRef,
  baseVersionId: CreateProcedureDraftPayload.shape.baseVersionId,
});

const refuse = (path: string[], code: string, reason: string) =>
  new DomainRejection('VALIDATION_FAILED', {
    fieldErrors: [fieldError(['payload', ...path], `CUSTOM:${code}`)],
    reason,
  });

/**
 * `createProcedureDraft` (S09 design §4.1, T09-007; S09-DR-010, 011, 013): an editable copy of a
 * procedure, empty or from a document. `procedure.author`; an agent may create one, and its draft
 * is `AGENT_DRAFT` whatever it asked for. Pasted `yamlText` without a `document` is parsed here;
 * text that does not parse is `VALIDATION_FAILED(YAML_INVALID)`. The procedure row is locked while the open drafts are
 * counted: a sixth is `PRECONDITION_FAILED(DRAFT_LIMIT)`.
 */
export function createProcedureDraftCommand() {
  return defineCommand({
    name: 'createProcedureDraft',
    payload: CreateProcedureDraftPayload,
    result: CreateProcedureDraftResult,
    permission: 'procedure.author',
    readPermission: 'procedure.read',
    allowedPrincipals: ['USER', 'AGENT_ON_BEHALF_OF_USER'],
    auditPayload: CreateDraftAudit,
    auditRefs: (payload, result) => ({
      procedureId: payload.procedureId,
      subjects: [{ type: 'procedure_draft', id: result.draftId }],
    }),

    async resource(tx, { procedureId }, ctx) {
      const procedure = await readProcedure(tx, ctx.tenantId, procedureId);
      return procedure === null ? null : procedureResource(procedure, ctx.receivedAt);
    },

    async handler(ctx, payload): Promise<HandlerResult<Result>> {
      const { trusted } = ctx;
      const tenantId = trusted.tenantId;
      await ctx.lock('procedure', payload.procedureId);
      const procedure = await readProcedure(ctx.tx, tenantId, payload.procedureId);
      if (procedure === null)
        throw new DomainRejection('NOT_FOUND', { reason: 'PROCEDURE_NOT_FOUND' });
      if (procedure.status === 'ARCHIVED') {
        throw new DomainRejection('PRECONDITION_FAILED', {
          fieldErrors: [fieldError(['payload', 'procedureId'], 'CUSTOM:PROCEDURE_ARCHIVED')],
          reason: 'PROCEDURE_ARCHIVED',
        });
      }
      if ((await countOpenDrafts(ctx.tx, tenantId, procedure.id)) >= MAX_OPEN_DRAFTS) {
        throw new DomainRejection('PRECONDITION_FAILED', {
          fieldErrors: [fieldError(['payload', 'procedureId'], 'CUSTOM:DRAFT_LIMIT')],
          reason: 'DRAFT_LIMIT',
        });
      }

      if (
        payload.baseVersionId !== undefined &&
        !(await versionBelongsTo(ctx.tx, tenantId, payload.baseVersionId, procedure.id))
      ) {
        throw refuse(['baseVersionId'], 'BASE_VERSION_UNKNOWN', 'BASE_VERSION_UNKNOWN');
      }
      // The author may paste the PDL text instead of a parsed document (the web's draft form).
      let document = payload.document;
      if (document === undefined && payload.yamlText !== undefined) {
        const parsed = parsePdl(payload.yamlText);
        if (!parsed.ok) throw refuse(['yamlText'], 'YAML_INVALID', 'YAML_INVALID');
        document = structuredClone(parsed.value) as Record<string, unknown>;
      }
      document ??= emptyDocument(procedure.key);
      if (document['key'] !== procedure.key) {
        throw refuse(['document', 'key'], 'KEY_MISMATCH', 'DOCUMENT_KEY_MISMATCH');
      }
      if (countNodes(document) > MAX_DOCUMENT_NODES) {
        throw refuse(['document'], 'TOO_MANY_NODES', 'DOCUMENT_TOO_MANY_NODES');
      }
      let hash: string;
      try {
        if (documentBytes(document) > MAX_DOCUMENT_BYTES) {
          throw refuse(['document'], 'DOCUMENT_TOO_LARGE', 'DOCUMENT_TOO_LARGE');
        }
        hash = documentHash(document);
      } catch (error) {
        if (error instanceof CanonicalJsonError) {
          throw refuse(['document'], 'NOT_CANONICALIZABLE', 'DOCUMENT_NOT_CANONICALIZABLE');
        }
        throw error;
      }

      const accountId =
        trusted.principal.type === 'USER' || trusted.principal.type === 'AGENT_ON_BEHALF_OF_USER'
          ? trusted.principal.accountId
          : null;
      if (accountId === null) {
        throw new DomainRejection('FORBIDDEN', { reason: 'CONTROLLED_REQUIRES_USER' });
      }
      const draftId = ctx.ids.nextAt('drf', ctx.now);
      await insertDraft(ctx.tx, tenantId, {
        id: draftId,
        procedureId: procedure.id,
        origin:
          trusted.principal.type === 'AGENT_ON_BEHALF_OF_USER' ? 'AGENT_DRAFT' : payload.origin,
        originRef: payload.originRef ?? null,
        // A draft of a published procedure changes its latest published version unless the author
        // names another base; publication checks that base is still the latest (S09-DR-033).
        baseVersionId: payload.baseVersionId ?? procedure.latestPublishedVersionId ?? null,
        document,
        documentHash: hash,
        yamlText: payload.yamlText ?? null,
        schemaVersion: schemaVersionOf(document) || DEFAULT_SCHEMA_VERSION,
        nodeCount: countNodes(document),
        contributors: upsertContributor([], accountId, ctx.now),
        savedBy: evaluatedPrincipalOf(trusted.principal),
        now: ctx.now,
      });
      ctx.transition({
        aggregate: { type: PROCEDURE_DRAFT_AGGREGATE, id: draftId },
        before: null,
        after: { state: 'OPEN', revision: 1 },
        refs: {
          procedureId: procedure.id as `prc_${string}`,
          subjects: [{ type: 'procedure_draft', id: draftId }],
        },
      });
      return {
        result: { draftId: draftId, revision: 1 },
        revisions: { [`${PROCEDURE_DRAFT_AGGREGATE}:${draftId}`]: 1 },
      };
    },
  });
}
