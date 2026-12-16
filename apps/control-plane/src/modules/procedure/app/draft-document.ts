import type { Instant, TenantId, Tx } from '@procedureos/contracts';
import type { ResolvedResource } from '@procedureos/kernel';
import { readDraft } from '../infra/draft-repository.js';
import { readProcedure } from '../infra/procedure-repository.js';
import { draftResource } from './draft-support.js';

/**
 * A draft's document for the compiler's `validateProcedure` (IF-24; S06 `DraftDocumentReader`):
 * read in the caller's transaction, with the resource authorization runs against. Absent in the
 * tenant, or its procedure absent, is `null`.
 */
export const draftDocumentReader = {
  async readDraftDocument(
    tx: Tx,
    tenantId: TenantId,
    draftId: string,
    loadedAt: Instant,
  ): Promise<{
    readonly draftId: string;
    readonly procedureId: string;
    readonly revision: number;
    readonly document: unknown;
    readonly resource: ResolvedResource;
  } | null> {
    const draft = await readDraft(tx, tenantId, draftId);
    if (draft === null) return null;
    const procedure = await readProcedure(tx, tenantId, draft.procedureId);
    if (procedure === null) return null;
    return {
      draftId: draft.id,
      procedureId: draft.procedureId,
      revision: draft.revision,
      document: draft.document,
      resource: draftResource(draft, procedure, loadedAt),
    };
  },
};
