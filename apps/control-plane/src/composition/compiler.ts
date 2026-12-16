import type { Clock, IdGenerator } from '@procedureos/contracts';
import type { Database } from '@procedureos/kernel';
import { CompilerService } from '../modules/compiler/index.js';
import type {
  CompileCatalog,
  CompileTelemetry,
  CompilerModuleDeps,
  FactSchemaSource,
} from '../modules/compiler/index.js';

export type CompilerCompositionDeps = {
  readonly db: Pick<Database, 'withTenantTx'>;
  readonly clock: Clock;
  readonly ids: IdGenerator;
  /** IF-14: `composeContext(...).registry`. */
  readonly factSchemas?: FactSchemaSource;
  /** Installed industry packages and action descriptors (S19 T19-001; absent in R1 deploys). */
  readonly catalog?: CompileCatalog;
  readonly onCompiled?: (event: CompileTelemetry) => void;
};

export type ComposedCompiler = {
  /** Also S09's `CompilerPort` (IF-21): pass it as `procedure.compiler`. */
  readonly service: CompilerService;
  /** For `registerProcessCommands(..., { compiler })`. */
  readonly module: CompilerModuleDeps;
};

/**
 * The compiler of a process (S06 §5.4, T06-036; R1: inline, no worker pool). `main-api.ts` hands
 * `service` to the procedure module as its compiler and `module` to the command registry.
 */
export function composeCompiler(deps: CompilerCompositionDeps): ComposedCompiler {
  const service = new CompilerService({
    db: deps.db,
    clock: deps.clock,
    ids: deps.ids,
    ...(deps.factSchemas === undefined ? {} : { factSchemas: deps.factSchemas }),
    ...(deps.catalog === undefined ? {} : { catalog: deps.catalog }),
    ...(deps.onCompiled === undefined ? {} : { onCompiled: deps.onCompiled }),
  });
  return { service, module: { service } };
}
