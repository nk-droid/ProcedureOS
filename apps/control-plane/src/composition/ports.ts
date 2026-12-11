import type { AuthorizationService, TenantResolver } from '@procedureos/contracts';
import { KernelInvariantError } from '@procedureos/kernel';
import type { FlagReader, PosEnv } from '@procedureos/kernel';

/**
 * Interim tenant resolver until S03 delivers IF-08: no installation is bound to a tenant, so only
 * tenant-optional routes (`getSystemStatus`, lifecycle ingress) succeed. Production composition
 * must not start without the real binding (S02 design §11).
 */
const NO_TENANTS_YET: TenantResolver = {
  resolve: () => Promise.resolve(null),
};

export class CompositionError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'CompositionError';
  }
}

export function interimTenantResolver(posEnv: PosEnv): TenantResolver {
  if (posEnv !== 'local' && posEnv !== 'dev') {
    throw new CompositionError(
      `no TenantResolver is bound (IF-08); refusing to start with POS_ENV=${posEnv}`,
    );
  }
  return NO_TENANTS_YET;
}

/**
 * Interim flag reader until T02-021: a flag-gated operation fails as a defect rather than run
 * ungated. No operation registered so far declares a flag.
 */
export const NO_FLAGS_YET: FlagReader = {
  snapshot: () =>
    Promise.reject(new KernelInvariantError('composition.no_flags', 'no FlagReader is bound')),
};

/**
 * Interim authorization until IF-09: every permission check fails closed (S9 answers
 * `DEPENDENCY_UNAVAILABLE`). `AUTHENTICATED_ONLY` operations never call it.
 */
export const NO_AUTHORIZATION_YET: Pick<AuthorizationService, 'authorize'> = {
  authorize: () =>
    Promise.reject(
      new KernelInvariantError('composition.no_authorization', 'no AuthorizationService is bound'),
    ),
};
