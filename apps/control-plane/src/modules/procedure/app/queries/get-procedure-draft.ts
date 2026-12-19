import {
  DRAFT_DOCUMENT_MAX_BYTES,
  GetProcedureDraftParams,
  ProcedureDraftView,
  formatInstant,
} from '@procedureos/contracts';
import type { ProcedureDraftView as View } from '@procedureos/contracts';
import { DomainRejection, defineQuery } from '@procedureos/kernel';
import { printPdl } from '@procedureos/pdl';
import { readDraft } from '../../infra/draft-repository.js';
import type { StoredDraft } from '../../infra/draft-repository.js';
import { readProcedure } from '../../infra/procedure-repository.js';
import { draftResource } from '../draft-support.js';

/** The text to edit: the author's own, else the document printed (an AI draft, a form edit). */
function textOf(draft: StoredDraft): string | null {
  if (draft.yamlText !== null) return draft.yamlText;
  const text = printPdl(draft.document);
  return text.length > DRAFT_DOCUMENT_MAX_BYTES ? null : text;
}

const draftView = (draft: StoredDraft): View => ({
  id: draft.id as View['id'],
  procedureId: draft.procedureId as View['procedureId'],
  status: draft.status,
  origin: draft.origin as View['origin'],
  baseVersionId: draft.baseVersionId as View['baseVersionId'],
  document: draft.document,
  documentHash: draft.documentHash,
  yamlText: textOf(draft),
  yamlValid: draft.yamlValid,
  schemaVersion: draft.schemaVersion,
  nodeCount: draft.nodeCount,
  lastCompilationErrorCount: draft.lastCompilationErrorCount,
  contributors: [...draft.contributors],
  revision: draft.revision,
  updatedAt: formatInstant(draft.updatedAt),
});

/**
 * `getProcedureDraft`: one draft with its document and the text to edit. `procedure.read` on the
 * draft; unknown to the caller is `NOT_FOUND`.
 */
export function getProcedureDraftQuery() {
  return defineQuery({
    name: 'getProcedureDraft',
    params: GetProcedureDraftParams,
    kind: 'GET',
    result: ProcedureDraftView,
    permission: 'procedure.read',
    readPermission: 'procedure.read',

    async resource(tx, { draftId }, ctx) {
      const draft = await readDraft(tx, ctx.tenantId, draftId);
      if (draft === null) return null;
      const procedure = await readProcedure(tx, ctx.tenantId, draft.procedureId);
      return procedure === null ? null : draftResource(draft, procedure, ctx.receivedAt);
    },

    async handler({ trusted, tx }, { draftId }) {
      const draft = await readDraft(tx, trusted.tenantId, draftId);
      if (draft === null) throw new DomainRejection('NOT_FOUND', { reason: 'DRAFT_NOT_FOUND' });
      return draftView(draft);
    },
  });
}
