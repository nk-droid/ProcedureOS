import type { TenantResolver } from '@procedureos/contracts';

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

export function interimTenantResolver(posEnv: string): TenantResolver {
  if (posEnv !== 'local' && posEnv !== 'development') {
    throw new CompositionError(
      `no TenantResolver is bound (IF-08); refusing to start with POS_ENV=${posEnv}`,
    );
  }
  return NO_TENANTS_YET;
}
