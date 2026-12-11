/**
 * Module `tenancy` public service interface (S00 §6). Owner: S03.
 * Other modules may import ONLY this file (R-DEP-01).
 */
export { TenancyTenantResolver } from './app/tenant-resolver.js';
export type {
  ResolutionEvent,
  ResolutionOutcome,
  TenancyTenantResolverOptions,
} from './app/tenant-resolver.js';
