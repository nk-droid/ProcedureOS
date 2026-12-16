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
export type { DraftDocument, DraftDocumentReader, FactSchemaSource } from './ports.js';
