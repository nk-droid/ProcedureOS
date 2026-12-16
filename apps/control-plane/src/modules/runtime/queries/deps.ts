import type {
  ExecutionFacts,
  ExecutionScopeDimensions,
  Instant,
  TenantId,
  Tx,
  TrustedContext,
} from '@procedureos/contracts';
import { DomainRejection } from '@procedureos/kernel';
import type { ResolvedResource } from '@procedureos/kernel';
import type { RuntimeQueryRepository } from '../repo/query-repository.js';
import type { RuntimeStateRepository } from '../repo/state-repository.js';
import type { RuntimeQueryAuthz } from './read-model.js';

/**
 * The scope a context snapshot records, as the run view shows it (S05 owns the snapshot; the
 * composition maps its dimensions). `null` when the snapshot is gone or carries no scope.
 */
export type RunScopeSource = {
  scopeOf(tx: Tx, tenantId: TenantId, snapshotId: string): Promise<ExecutionScopeDimensions | null>;
};

export type RuntimeQueryDeps = {
  readonly state: RuntimeStateRepository;
  readonly reads: RuntimeQueryRepository;
  readonly authz: RuntimeQueryAuthz;
  /** The run's scope for `getExecution`; without it the view carries no `scopeDimensions`. */
  readonly scopes?: RunScopeSource;
};

/**
 * S8 for a run (S10-DR-101): the run as an `EXECUTION` resource with its facts, or `null`
 * (`NOT_FOUND`) when the caller's tenant has no such run. The kernel's S9 then answers a run the
 * caller may not read as `NOT_FOUND` too, so an invisible run and a missing one look the same.
 */
export function runResource(deps: Pick<RuntimeQueryDeps, 'reads'>) {
  return async (
    tx: Tx,
    params: { readonly runId: string },
    ctx: TrustedContext,
  ): Promise<ResolvedResource | null> => {
    const execution = await deps.reads.executionFacts(tx, ctx.tenantId, params.runId);
    return execution === null ? null : executionResource(execution, ctx.receivedAt);
  };
}

/** The `EXECUTION` resource of a run's facts, loaded by the runtime. */
export const executionResource = (
  execution: ExecutionFacts,
  loadedAt: Instant,
): ResolvedResource => ({
  ref: { kind: 'EXECUTION', id: execution.runId },
  facts: { kind: 'EXECUTION', execution, loadedAt, loadedBy: 'runtime' },
});

/**
 * The tenant's run register as one `EXECUTION` resource, for `listExecutions` (as S09's catalog
 * is for `listProcedures`): `ANY` grants read it; owner- and participant-scoped grants see no
 * runs through it until per-row filtering lands.
 */
export const EXECUTION_REGISTER_ID = 'register';
export const executionRegister = (loadedAt: Instant): ResolvedResource =>
  executionResource(
    {
      runId: EXECUTION_REGISTER_ID,
      procedureId: EXECUTION_REGISTER_ID,
      versionId: EXECUTION_REGISTER_ID,
      requesterAccountId: '',
      initiatorAccountId: '',
      ownerAccountIds: [],
      participantAccountIds: [],
      procedureOwnerAccountIds: [],
      policies: {},
    },
    loadedAt,
  );

/** A run or step the caller's tenant does not have, or that vanished after S8. */
export const notFound = (reason: 'RUN_NOT_FOUND' | 'STEP_NOT_FOUND') =>
  new DomainRejection('NOT_FOUND', { reason });
