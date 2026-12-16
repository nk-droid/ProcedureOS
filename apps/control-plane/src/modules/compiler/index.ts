/**
 * Module `compiler` public service interface (S00 §6). Owner: S06.
 * Other modules may import ONLY this file (R-DEP-01). `CompilerService` implements S09's
 * `CompilerPort` (IF-21); the pure compiler is `@procedureos/compiler`.
 */
export { CompilerService, compileResultOf } from './services/compile-service.js';
export type {
  CompileOutcome,
  CompileRequest,
  CompileTelemetry,
  CompilerServiceDeps,
} from './services/compile-service.js';
export { registerCompilerCommands, registerCompilerQueries } from './app/register.js';
export type { CompilerModuleDeps } from './app/register.js';
export { DIAGNOSTIC_CATALOG } from './app/queries/get-diagnostic-catalog.js';
export type {
  CompileCatalog,
  DraftDocument,
  DraftDocumentReader,
  FactSchemaSource,
} from './ports.js';
