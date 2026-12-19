import {
  ListProcedureDraftsParams,
  ListProcedureDraftsResult,
  formatInstant,
} from '@procedureos/contracts';
import type { ProcedureDraftItem } from '@procedureos/contracts';
import { defineQuery } from '@procedureos/kernel';
import { listOpenDrafts } from '../../infra/draft-repository.js';
import type { OpenDraft } from '../../infra/draft-repository.js';
import { readProcedure } from '../../infra/procedure-repository.js';
import { procedureResource } from '../catalog.js';
import { notFoundProcedure } from './procedure-not-found.js';

function lastEditor(draft: OpenDraft): string | null {
  const [latest] = [...draft.contributors].sort((a, b) => (a.lastAt < b.lastAt ? 1 : -1));
  return latest?.accountId ?? null;
}

const draftItem = (draft: OpenDraft): ProcedureDraftItem => ({
  draftId: draft.id as ProcedureDraftItem['draftId'],
  origin: draft.origin as ProcedureDraftItem['origin'],
  baseVersionId: draft.baseVersionId as ProcedureDraftItem['baseVersionId'],
  stepCount: draft.nodeCount,
  lastEditedBy: lastEditor(draft),
  revision: draft.revision,
  updatedAt: formatInstant(draft.updatedAt),
});

/**
 * `listProcedureDrafts`: the drafts of one procedure that can still be edited, last edited first.
 * A draft has no version until it is submitted, so `listProcedureVersions` cannot show it.
 */
export function listProcedureDraftsQuery() {
  return defineQuery({
    name: 'listProcedureDrafts',
    params: ListProcedureDraftsParams,
    kind: 'GET',
    result: ListProcedureDraftsResult,
    permission: 'procedure.read',
    readPermission: 'procedure.read',

    async resource(tx, params, ctx) {
      const procedure = await readProcedure(tx, ctx.tenantId, params.procedureId);
      return procedure === null ? null : procedureResource(procedure, ctx.receivedAt);
    },

    async handler({ trusted, tx }, { procedureId }) {
      const procedure = await readProcedure(tx, trusted.tenantId, procedureId);
      if (procedure === null) throw notFoundProcedure();
      const drafts = await listOpenDrafts(tx, trusted.tenantId, procedureId);
      return { items: drafts.map(draftItem) };
    },
  });
}
