/**
 * Module `procedure` public service interface (S00 §6). Owner: S09.
 * Other modules may import ONLY this file (R-DEP-01). The ports the module provides (IF-24,
 * IF-25) are typed in `@procedureos/contracts`; the ports it consumes are defined in `ports/`.
 */
export type {
  ArtifactSigner,
  AuthorizationPort,
  CompilationView,
  CompileResult,
  CompilerDiagnostic,
  CompilerPort,
  CoverageLedgerQuery,
  HoldQuery,
  OperationalHoldView,
  ResolvedDependency,
  SemanticDiffPort,
  SodDecision,
} from './ports/index.js';
