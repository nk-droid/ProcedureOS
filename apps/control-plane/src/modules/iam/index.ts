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
