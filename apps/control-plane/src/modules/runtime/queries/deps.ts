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
import type { RuntimeIrCache } from '../services/ir-cache.js';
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
  /** The pinned procedures, for the order of their steps; without it obligations go by key. */
  readonly irs?: Pick<RuntimeIrCache, 'load'>;
  /** The run's scope for `getExecution`; without it the view carries no `scopeDimensions`. */
  readonly scopes?: RunScopeSource;
  /**
   * Whether a person is still independent enough to record the run's decision (S13 owns the rule).
   * Without it the decision step follows the caller's permission alone.
   */
  readonly deciderIndependent?: (
    tx: Tx,
    run: { readonly runId: string; readonly procedureVersionId: string },
    accountId: string,
  ) => Promise<boolean>;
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
 * is for `listProcedures`). Without a viewer only `ANY` grants read it. With the viewer listed as
 * its owner and participant, owner- and participant-scoped grants pass it too (as for
 * `getIssueLinks`), and `listExecutions` keeps only the runs that viewer takes part in.
 */
export const EXECUTION_REGISTER_ID = 'register';
export const executionRegister = (
  loadedAt: Instant,
  viewer: readonly string[] = [],
): ResolvedResource =>
  executionResource(
    {
      runId: EXECUTION_REGISTER_ID,
      procedureId: EXECUTION_REGISTER_ID,
      versionId: EXECUTION_REGISTER_ID,
      requesterAccountId: '',
      initiatorAccountId: '',
      ownerAccountIds: viewer,
      participantAccountIds: viewer,
      procedureOwnerAccountIds: [],
      policies: {},
    },
    loadedAt,
  );

/** A run or step the caller's tenant does not have, or that vanished after S8. */
export const notFound = (reason: 'RUN_NOT_FOUND' | 'STEP_NOT_FOUND') =>
  new DomainRejection('NOT_FOUND', { reason });
