import type { ActorCheck, HumanStepView, TrustedContext, Tx } from '@procedureos/contracts';
import { TaskAssigned } from '@procedureos/contracts/work';
import { buildStepPerformFacts } from '../domain/step-facts.js';
import type { WorkGatewayDeps } from '../ports/index.js';
import { holderOf } from '../repo/assignments.repo.js';
import type { AssignmentRecord } from '../repo/assignments.repo.js';
import type { WorkRepos } from './repos.js';

const TERMINAL_STEP_STATES: ReadonlySet<string> = new Set([
  'COMPLETED',
  'SKIPPED',
  'WAIVED',
  'FAILED',
  'CANCELLED',
]);

/** `accountId` of a `USER` principal; anything else (agent, app, job) is not a human actor. */
export const userAccountOf = (ctx: TrustedContext): string | undefined =>
  ctx.principal.type === 'USER' ? ctx.principal.accountId : undefined;

const deny = (code: NonNullable<ActorCheck['code']>, policyVersionId = 'none'): ActorCheck => ({
  allowed: false,
  code,
  policyVersionId,
});

/** Whether `accountId` is an active member of the pool's role mapping now. */
async function eligibleForPool(
  deps: WorkGatewayDeps,
  tx: Tx,
  step: HumanStepView,
  open: AssignmentRecord,
  accountId: string,
): Promise<boolean> {
  if (open.poolMappingKey === null) return false;
  const resolved = await deps.roles.resolve(
    tx,
    step.tenantId,
    open.poolMappingKey,
    deps.clock.now(),
  );
  return (
    resolved.status !== 'UNMAPPED' &&
    resolved.users.some((u) => u.active && u.accountId === accountId)
  );
}

/**
 * `checkActor` (design §5.4): `USER` principals only. The open performer assignment is locked
 * (`FOR UPDATE`), the actor must hold it or be eligible for its pool, and the step-level
 * `execution.read` check runs with the step's facts. Only then does a pool claim (A3) or an
 * assigned start (A4) change the row, so a denial leaves nothing behind. Business denials are
 * returned, never thrown.
 */
export async function checkActor(
  deps: WorkGatewayDeps,
  repos: WorkRepos,
  tx: Tx,
  ctx: TrustedContext,
  step: HumanStepView,
  action: 'START' | 'COMPLETE',
): Promise<ActorCheck> {
  const me = userAccountOf(ctx);
  if (me === undefined) return deny('FORBIDDEN');
  if (TERMINAL_STEP_STATES.has(step.state)) return deny('STEP_NOT_ACTIONABLE');
  const open = await repos.assignments.openForUpdate(tx, step.tenantId, step.stepId, 'main');
  if (open?.kind !== 'PERFORMER') return deny('STEP_NOT_ACTIONABLE');

  const pooled = open.status === 'POOL_OPEN';
  if (pooled) {
    if (!(await eligibleForPool(deps, tx, step, open, me))) return deny('FORBIDDEN');
  } else if (holderOf(open) !== me) {
    return deny('FORBIDDEN');
  }

  const decision = await deps.iam.authorize(
    ctx,
    'execution.read',
    { kind: 'STEP', id: step.stepId },
    buildStepPerformFacts({
      step,
      actorAccountId: me,
      ...(open.poolMappingKey === null ? {} : { roleBinding: open.poolMappingKey }),
      now: deps.clock.now(),
    }),
    { tx, controlled: false },
  );
  if (!decision.allowed) return deny(decision.code ?? 'FORBIDDEN', decision.policyVersionId);

  const claim = pooled || (action === 'START' && open.status === 'ASSIGNED');
  if (claim && !(await repos.assignments.claim(tx, step.tenantId, open.id, me))) {
    return deny('FORBIDDEN', decision.policyVersionId);
  }
  if (pooled) {
    await deps.outbox.enqueue(tx, {
      eventType: TaskAssigned.type,
      schemaVersion: TaskAssigned.schemaVersion,
      aggregate: { type: 'assignment', id: open.id, revision: open.revision + 1 },
      data: {
        runId: step.runId,
        stepId: step.stepId,
        nodeId: step.nodeId,
        assignmentId: open.id,
        kind: open.kind,
        assigneeKind: 'USER',
        assigneeAccountId: me,
        ...(open.poolRoleKey === null ? {} : { poolRoleKey: open.poolRoleKey }),
        slotKey: open.slotKey,
        stageIndex: open.stageIndex,
        ...(open.dueAt === null ? {} : { dueAt: open.dueAt }),
        source: 'CLAIM',
      },
      occurredAt: deps.clock.now(),
      tenantId: step.tenantId,
      dataOrigin: step.run.dataOrigin,
      ...(step.run.namespace === undefined ? {} : { namespace: step.run.namespace }),
    });
  }
  return {
    allowed: true,
    assignmentId: open.id,
    claimed: claim,
    ...(decision.viaDelegationId === undefined
      ? {}
      : { viaDelegationId: decision.viaDelegationId }),
    policyVersionId: decision.policyVersionId,
  };
}
