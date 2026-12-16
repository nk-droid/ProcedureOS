import type {
  AuthorizationService,
  Clock,
  ExecutionFacts,
  HumanStepView,
  TenantId,
  TrustedContext,
  Tx,
} from '@procedureos/contracts';
import { DomainRejection } from '@procedureos/kernel';
import type { ResolvedResource } from '@procedureos/kernel';
import { executionFactsOf } from '../../domain/sod-facts.js';
import type { ApprovalRuntime, DecideApprovalDeps, RoleMappingLookup } from '../../ports/index.js';

/** What the work queries read with; each port is optional until its owner delivers it. */
export type WorkQueryDeps = DecideApprovalDeps & {
  /** `getMyCapabilities`, for who may see approval comments. */
  readonly capabilities: Pick<AuthorizationService, 'getMyCapabilities'>;
  readonly clock: Clock;
  /** Pool eligibility for the "may complete" answer; without it a pooled task is not offered. */
  readonly roles?: RoleMappingLookup | undefined;
  /** S10's run facts (owners, participants), so participant-scoped grants are judged on the run. */
  readonly runs?:
    | {
        executionFacts(tx: Tx, tenantId: TenantId, runId: string): Promise<ExecutionFacts | null>;
      }
    | undefined;
};

export const unavailable = (reason: string) =>
  new DomainRejection('DEPENDENCY_UNAVAILABLE', { reason });

export function runtimeOf(deps: {
  readonly runtime?: ApprovalRuntime | undefined;
}): ApprovalRuntime {
  if (deps.runtime === undefined) throw unavailable('RUNTIME_NOT_WIRED');
  return deps.runtime;
}

/**
 * S8 for a step: the step's run as an `EXECUTION` resource, so `execution.read` is judged on the
 * run's owners and participants. An unknown step is `NOT_FOUND` (from S10's `getStepView`).
 */
export async function stepResource(
  deps: WorkQueryDeps,
  tx: Tx,
  ctx: TrustedContext,
  step: HumanStepView,
): Promise<ResolvedResource> {
  const execution =
    (await deps.runs?.executionFacts(tx, ctx.tenantId, step.runId)) ?? executionFactsOf(step, {});
  return {
    ref: { kind: 'EXECUTION', id: step.runId },
    facts: { kind: 'EXECUTION', execution, loadedAt: ctx.receivedAt, loadedBy: 'work' },
  };
}
