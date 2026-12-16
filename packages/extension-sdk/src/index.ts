/**
 * @procedureos/extension-sdk — Extension interfaces (ContextAdapter, ActionProvider, EvidenceVerifier, IndustryModule).
 * Owner: S02. The context interfaces are S05's (IF-16 semantics, P-05-09).
 */
export {
  ADAPTER_CALL_DEADLINE_MS,
  MAX_ADAPTER_RETRIES,
  RESOLUTION_DEADLINE_MS,
  adapterDeclarationProblems,
  adapterResultProblems,
} from './context-adapter.js';
export type { ContextAdapter, ContextAdapterDeclaration } from './context-adapter.js';
export {
  ApplicabilitySpec,
  ContextProfileV1,
  DeclarativeFieldRule,
  FieldMappingSetV1,
  MAX_PREDICATE_DEPTH,
  PREDICATE_OPS,
  Predicate,
  UPSTREAM_FIELD_PATH_PATTERN,
  predicateDepth,
  predicateFields,
  validateContextProfile,
} from './context-profile.js';
export type {
  ContextExtensionRegistry,
  PredicateOp,
  PredicatePrimitive,
  ProfileValidation,
} from './context-profile.js';
