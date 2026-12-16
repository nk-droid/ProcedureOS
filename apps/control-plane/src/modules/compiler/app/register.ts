import type { CommandRegistry, QueryRegistry } from '@procedureos/kernel';
import { draftDocumentReader } from '../../procedure/index.js';
import type { DraftDocumentReader } from '../ports.js';
import type { CompilerService } from '../services/compile-service.js';
import { validateProcedureCommand } from './commands/validate-procedure.js';
import { getCompilationResultQuery } from './queries/get-compilation-result.js';
import { getDiagnosticCatalogQuery } from './queries/get-diagnostic-catalog.js';

export type CompilerModuleDeps = {
  /** Without it `validateProcedure` is `DEPENDENCY_UNAVAILABLE`. */
  readonly service?: CompilerService;
  /** S09's drafts by default. */
  readonly drafts?: DraftDocumentReader;
};

/** `validateProcedure`; it changes no aggregate, so it registers no lock. */
export function registerCompilerCommands(
  registry: CommandRegistry,
  deps: CompilerModuleDeps = {},
): CommandRegistry {
  return registry.register(
    validateProcedureCommand({
      drafts: deps.drafts ?? draftDocumentReader,
      ...(deps.service === undefined ? {} : { service: deps.service }),
    }),
  );
}

export function registerCompilerQueries(registry: QueryRegistry): QueryRegistry {
  return registry.register(getCompilationResultQuery()).register(getDiagnosticCatalogQuery());
}
