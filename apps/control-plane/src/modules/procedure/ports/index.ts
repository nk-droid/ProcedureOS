/**
 * Consumer-defined ports of the procedure module (S09 design §4.4). Adapters live in the
 * composition root; the module never imports another module's code (R-DEP-01).
 */
export type {
  CompilationView,
  CompileResult,
  CompilerDiagnostic,
  CompilerPort,
  ResolvedDependency,
  SemanticDiffPort,
  StoredIr,
} from './compiler.js';
export type { CoverageLedgerQuery } from './coverage-ledger.js';
export type { AuthorizationPort, SodDecision } from './authorization.js';
export type { HoldQuery, OperationalHoldView } from './hold-query.js';
export type { ArtifactSigner } from './artifact-signer.js';
export type { TemplateCatalog } from './templates.js';
export type { PolicyDefaults, TenantPolicyDefaults } from './tenant-defaults.js';
