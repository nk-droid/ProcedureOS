/**
 * Module `iam` public service interface (S00 §6). Owner: S03.
 * Other modules may import ONLY this file (R-DEP-01).
 */
export { bumpPolicyVersion } from './app/policy-versioning.js';
export type {
  PolicyChange,
  PolicyVersionRef,
  PolicyVersioningDeps,
} from './app/policy-versioning.js';
export { seedTenantAuthorization } from './app/seeding.js';
export { IamAuthorizationService } from './app/authorization-service.js';
export type { AuthzDecisionEvent, IamAuthorizationOptions } from './app/authorization-service.js';
export {
  GROUP_FRESHNESS_SECONDS,
  GroupsUnavailableError,
  IdentityDirectory,
} from './app/identity-directory.js';
export type { GroupSource, IdentityDirectoryOptions } from './app/identity-directory.js';
export { PolicyStore } from './app/policy-store.js';
export type { PolicyStoreOptions } from './app/policy-store.js';
export type { SodEvaluator, SodInput, SodOutcome } from './domain/evaluator/sod.js';
export { sodEngine } from './domain/sod/rules/index.js';
