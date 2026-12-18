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
  StoredIr,
} from './ports/index.js';
export { registerProcedureCommands, registerProcedureQueries } from './app/register.js';
export type { ProcedureModuleDeps } from './app/register.js';
export { PROCEDURE_LOCK } from './app/catalog.js';
export {
  weakenedPaths,
  effectivePolicies,
  BUILT_IN_POLICY_DEFAULTS,
} from './domain/review-policy.js';
export type { PolicyDefaults, TenantPolicyDefaults } from './ports/tenant-defaults.js';
export type { TemplateCatalog } from './ports/templates.js';
export { createVersionSelector } from './app/selector.js';
export { draftDocumentReader } from './app/draft-document.js';
export { createVersionReader } from './app/version-reader.js';
export { readPdlDocument } from './infra/version-repository.js';
export type { PublishedArtifact } from './app/version-reader.js';
export {
  readDraftingBaseDocument,
  readDraftingBaseVersion,
  readDraftingProcedure,
} from './app/drafting-reads.js';
export type { DraftingBaseVersion, DraftingProcedure } from './app/drafting-reads.js';
