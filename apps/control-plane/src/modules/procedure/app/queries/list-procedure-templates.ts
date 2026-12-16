import { ListProcedureTemplatesParams, ProcedureTemplateView } from '@procedureos/contracts';
import { defineQuery } from '@procedureos/kernel';
import type { TemplateCatalog } from '../../ports/templates.js';
import { catalogResource } from '../catalog.js';

export type ListProcedureTemplatesDeps = {
  /** The S19 registry and tenant templates; without it the list is empty (R1). */
  readonly templates?: TemplateCatalog;
};

/**
 * `listProcedureTemplates` (S09 design §4.3, T09-006): the templates a new procedure can start
 * from, by `templateRef`. `procedure.read` tenant-wide.
 */
export function listProcedureTemplatesQuery(deps: ListProcedureTemplatesDeps = {}) {
  return defineQuery({
    name: 'listProcedureTemplates',
    params: ListProcedureTemplatesParams,
    kind: 'LIST',
    result: ProcedureTemplateView,
    permission: 'procedure.read',
    sort: { keys: [], direction: 'asc' },
    cursorKey: (item) => [item.templateRef],
    resource: (_tx, _params, ctx) => Promise.resolve(catalogResource(ctx.receivedAt)),

    async handler({ trusted, tx }, params, page) {
      const after = page.after?.[0];
      const all = await (deps.templates?.list(tx, trusted, {
        ...(params.domain === undefined ? {} : { domain: params.domain }),
      }) ?? Promise.resolve([]));
      return [...all]
        .sort((a, b) =>
          a.templateRef < b.templateRef ? -1 : a.templateRef > b.templateRef ? 1 : 0,
        )
        .filter((template) => typeof after !== 'string' || template.templateRef > after)
        .slice(0, page.fetch);
    },
  });
}
