import type { ProcedureTemplateView, TrustedContext, Tx } from '@procedureos/contracts';

/**
 * Procedure templates from the S19 package registry and the tenant's own (S09 design §4.3).
 * Without the port (R1: no registry yet) `listProcedureTemplates` answers an empty list.
 */
export type TemplateCatalog = {
  list(
    tx: Tx,
    ctx: TrustedContext,
    filter: { readonly domain?: string },
  ): Promise<readonly ProcedureTemplateView[]>;
};
