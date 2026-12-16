import type { AggregateLockRegistry, CommandRegistry, QueryRegistry } from '@procedureos/kernel';
import type { TemplateCatalog } from '../ports/templates.js';
import type { TenantPolicyDefaults } from '../ports/tenant-defaults.js';
import { PROCEDURE_LOCK } from './catalog.js';
import { archiveProcedureCommand } from './commands/archive-procedure.js';
import { createProcedureCommand } from './commands/create-procedure.js';
import { updateProcedureMetadataCommand } from './commands/update-procedure-metadata.js';
import { getProcedureQuery } from './queries/get-procedure.js';
import { listProcedureTemplatesQuery } from './queries/list-procedure-templates.js';
import { listProceduresQuery } from './queries/list-procedures.js';

export type ProcedureModuleDeps = {
  readonly defaults?: TenantPolicyDefaults;
  readonly templates?: TemplateCatalog;
};

/** Registers the catalog commands and the `procedure` lock their `expected` names. */
export function registerProcedureCommands(
  registry: CommandRegistry,
  locks: AggregateLockRegistry,
  deps: ProcedureModuleDeps = {},
): CommandRegistry {
  locks.register(PROCEDURE_LOCK);
  const defaults = deps.defaults === undefined ? {} : { defaults: deps.defaults };
  return registry
    .register(createProcedureCommand(defaults))
    .register(updateProcedureMetadataCommand(defaults))
    .register(archiveProcedureCommand());
}

/** Registers the catalog queries. */
export function registerProcedureQueries(
  registry: QueryRegistry,
  deps: ProcedureModuleDeps = {},
): QueryRegistry {
  return registry
    .register(getProcedureQuery())
    .register(listProceduresQuery())
    .register(
      listProcedureTemplatesQuery(
        deps.templates === undefined ? {} : { templates: deps.templates },
      ),
    );
}
