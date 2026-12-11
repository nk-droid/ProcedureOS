import type { AuthorizationService } from '@procedureos/contracts';
import { KernelInvariantError } from '@procedureos/kernel';
import type { FlagReader } from '@procedureos/kernel';

/** A composition the deployment must not run; the process exits with EX_CONFIG. */
export class CompositionError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'CompositionError';
  }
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
