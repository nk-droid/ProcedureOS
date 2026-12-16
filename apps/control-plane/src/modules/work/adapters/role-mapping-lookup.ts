import type { Instant, ResolvedPrincipals, TenantId, TrustedContext } from '@procedureos/contracts';
import type { RoleMappingRequest } from '../../iam/index.js';
import { mappingKeyOf } from '../domain/approval-policy.js';
import type { RoleMappingLookup } from '../ports/index.js';
import type { SystemContexts } from './ir-context-source.js';

/** S03's `resolveRoleMapping` with its in-transaction request (`RoleMappingResolver`). */
export type RoleMappingResolverPort = {
  resolveRoleMapping(
    ctx: TrustedContext,
    mappingKey: string,
    at: Instant,
    request?: RoleMappingRequest,
  ): Promise<ResolvedPrincipals>;
};

/**
 * `RoleMappingLookup` over S03's resolver (T11-012): the cached policy version's mapping at `at`,
 * read in S10's transaction, without group expansion, so activation makes no gateway call. Group
 * members become eligible through S03's evaluator at decision time (S11-DR-024).
 */
export function resolverRoleMappingLookup(deps: {
  readonly resolver: RoleMappingResolverPort;
  readonly contexts: SystemContexts;
}): RoleMappingLookup {
  return {
    resolve: (tx, tenantId: TenantId, mappingKey, at) =>
      deps.resolver.resolveRoleMapping(deps.contexts(tenantId), mappingKeyOf(mappingKey), at, {
        tx,
        expandGroups: false,
      }),
  };
}
