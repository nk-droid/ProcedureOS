import { ListProceduresParams, ProcedureView } from '@procedureos/contracts';
import { defineQuery } from '@procedureos/kernel';
import { listProcedureRows } from '../../infra/procedure-repository.js';
import { catalogResource, procedureView } from '../catalog.js';

/**
 * `listProcedures` (S09 design §4.3, T09-006): the catalog by name, filtered by status, domain,
 * owner and a trigram text match on the name. `procedure.read` tenant-wide. Paged by (name, id).
 */
export function listProceduresQuery() {
  return defineQuery({
    name: 'listProcedures',
    params: ListProceduresParams,
    kind: 'LIST',
    result: ProcedureView,
    permission: 'procedure.read',
    sort: { keys: ['name'], direction: 'asc' },
    resource: (_tx, _params, ctx) => Promise.resolve(catalogResource(ctx.receivedAt)),

    async handler({ trusted, tx }, params, page) {
      const [name, id] = page.after ?? [];
      const after =
        typeof name === 'string' && typeof id === 'string' ? ([name, id] as const) : null;
      const rows = await listProcedureRows(tx, trusted.tenantId, params, {
        after,
        fetch: page.fetch,
      });
      return rows.map(procedureView);
    },
  });
}
