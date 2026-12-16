/**
 * Module `context` public service interface (S00 §6). Owner: S05.
 * Other modules may import ONLY this file (R-DEP-01).
 */
export {
  ContextRegistry,
  REGISTRY_ACTOR,
  contextValidationRejection,
} from './app/context-registry.js';
export type {
  ContextRegistryCatalog,
  ContextRegistryOptions,
  ProvidedFactSchema,
  RegisterContractInput,
  RegisterFactSchemaInput,
  RegisteredContract,
  RegisteredFactSchema,
} from './app/context-registry.js';
export type { ContractValidation, RegistryView } from './domain/contract-rules.js';
export type { RegisteredFor } from './infra/registry-repository.js';
export { ContextExtensionCatalog } from './registry/adapter.registry.js';
export { SubjectResolution } from './app/subject-resolution.js';
export type { StableIdOption } from './app/subject-resolution.js';
export { externalValuesOf, resolveRows, validAt } from './domain/resolution.js';
export type { ResolutionRow, ResolveOptions } from './domain/resolution.js';
