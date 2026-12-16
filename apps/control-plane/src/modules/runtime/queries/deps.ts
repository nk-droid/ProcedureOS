import type { Tx, TrustedContext } from '@procedureos/contracts';
import { DomainRejection } from '@procedureos/kernel';
import type { ResolvedResource } from '@procedureos/kernel';
import type { RuntimeQueryRepository } from '../repo/query-repository.js';
import type { RuntimeStateRepository } from '../repo/state-repository.js';
import type { RuntimeQueryAuthz } from './read-model.js';

export type RuntimeQueryDeps = {
  readonly state: RuntimeStateRepository;
  readonly reads: RuntimeQueryRepository;
  readonly authz: RuntimeQueryAuthz;
};

/**
 * S8 for a run (S10-DR-101): the run as an `EXECUTION` resource, or `null` (`NOT_FOUND`) when the
 * caller's tenant has no such run. The kernel's S9 then answers a run the caller may not read as
 * `NOT_FOUND` too, so an invisible run and a missing one look the same.
 */
export function runResource(deps: Pick<RuntimeQueryDeps, 'reads'>) {
  return async (
    tx: Tx,
    params: { readonly runId: string },
    ctx: TrustedContext,
  ): Promise<ResolvedResource | null> =>
    (await deps.reads.runExists(tx, ctx.tenantId, params.runId))
      ? { ref: { kind: 'EXECUTION', id: params.runId } }
      : null;
}

/** A run or step the caller's tenant does not have, or that vanished after S8. */
export const notFound = (reason: 'RUN_NOT_FOUND' | 'STEP_NOT_FOUND') =>
  new DomainRejection('NOT_FOUND', { reason });
