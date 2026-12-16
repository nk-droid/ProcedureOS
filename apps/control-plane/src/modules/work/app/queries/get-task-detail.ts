import type { HumanStepView, TrustedContext, Tx } from '@procedureos/contracts';
import { GetTaskDetailParams, TaskDetailView } from '@procedureos/contracts/work';
import type { ApprovalPolicy, TaskActionState } from '@procedureos/contracts/work';
import { defineQuery } from '@procedureos/kernel';
import { aggregate, compatOf } from '../../domain/approval-aggregate.js';
import { notActionable } from '../../domain/decision-rules.js';
import { buildStepActorFacts } from '../../domain/sod-facts.js';
import { userAccountOf } from '../../gateway/actor.js';
import { createWorkRepos } from '../../gateway/repos.js';
import { holderOf } from '../../repo/assignments.repo.js';
import type { AssignmentRecord } from '../../repo/assignments.repo.js';
import { decisionFacts, loadApproval } from '../commands/decide-approval.js';
import { runtimeOf, stepResource } from './deps.js';
import type { WorkQueryDeps } from './deps.js';

const CLOSED: ReadonlySet<string> = new Set([
  'COMPLETED',
  'SKIPPED',
  'WAIVED',
  'FAILED',
  'CANCELLED',
]);

const no = (reasonCode: string): TaskActionState => ({ allowed: false, reasonCode });
const yes: TaskActionState = { allowed: true };

/**
 * Whether the caller may complete the step now: the same checks as S10's `checkActor`, without
 * the lock and without claiming. A pooled task is open to the pool's current members.
 */
async function canComplete(
  deps: WorkQueryDeps,
  tx: Tx,
  ctx: TrustedContext,
  step: HumanStepView,
  performer: AssignmentRecord | undefined,
): Promise<TaskActionState> {
  const me = userAccountOf(ctx);
  if (me === undefined) return no('FORBIDDEN');
  if (step.nodeType === 'approval') return no('NOT_A_WORK_STEP');
  if (CLOSED.has(step.state) || performer === undefined) return no('STEP_NOT_ACTIONABLE');
  if (performer.status === 'POOL_OPEN') {
    const resolved =
      performer.poolMappingKey === null || deps.roles === undefined
        ? undefined
        : await deps.roles.resolve(tx, step.tenantId, performer.poolMappingKey, deps.clock.now());
    const eligible =
      resolved !== undefined &&
      resolved.status !== 'UNMAPPED' &&
      resolved.users.some((u) => u.active && u.accountId === me);
    if (!eligible) return no('NOT_ASSIGNEE');
  } else if (holderOf(performer) !== me) {
    return no('NOT_ASSIGNEE');
  }
  const decision = await deps.iam.authorize(
    ctx,
    'execution.read',
    { kind: 'STEP', id: step.stepId },
    buildStepActorFacts({
      step,
      actorAccountId: me,
      ...(performer.poolMappingKey === null ? {} : { roleBinding: performer.poolMappingKey }),
      now: deps.clock.now(),
    }),
    { tx, controlled: false },
  );
  return decision.allowed ? yes : no(decision.code ?? 'FORBIDDEN');
}

/** Whether the caller may decide the approval now: open slot, no earlier decision, S03 and SoD. */
async function canDecide(
  deps: WorkQueryDeps,
  tx: Tx,
  ctx: TrustedContext,
  step: HumanStepView,
  repos: ReturnType<typeof createWorkRepos>,
): Promise<{
  action: TaskActionState;
  policy?: ApprovalPolicy;
  resolved?: boolean;
  outcome?: string;
}> {
  const me = userAccountOf(ctx);
  if (step.nodeType !== 'approval') return { action: no('NOT_AN_APPROVAL') };
  const loaded = await loadApproval(deps, tx, ctx, step.stepId);
  const records = await repos.approvals.forStep(tx, step.tenantId, step.stepId);
  const state = aggregate(
    loaded.policy,
    records,
    compatOf(loaded.policy, step.obligations),
    step.stepId,
  );
  const base = {
    policy: loaded.policy,
    resolved: state.resolved,
    ...(state.outcome === undefined ? {} : { outcome: state.outcome }),
  };
  if (me === undefined) return { ...base, action: no('FORBIDDEN') };
  const blocked = notActionable({
    step,
    policy: loaded.policy,
    records,
    compat: compatOf(loaded.policy, step.obligations),
    actor: me,
    decisionRevision: step.run.decisionRevision,
  });
  if (blocked !== null) return { ...base, action: no(blocked) };
  const { facts } = await decisionFacts(deps, repos, tx, loaded, me, deps.clock.now());
  const decision = await deps.iam.authorize(
    ctx,
    'approval.decide',
    { kind: 'APPROVAL', id: step.stepId },
    facts,
    // A hint for the screen in a read-only transaction; `decideApproval` re-checks under the lock.
    { tx, controlled: false, advisory: true },
  );
  return { ...base, action: decision.allowed ? yes : no(decision.code ?? 'FORBIDDEN') };
}

/**
 * `getTaskDetail` (S11 design §4.2, T11-018; S11-DR-053): one human step as the viewer sees it:
 * title and instructions from the pinned IR's labels, the materialized form, the approval policy
 * and its progress, what the viewer may do now with the server's reason code when not
 * (`actions`), and the revisions a command must echo. `execution.read` on the step's run; a step
 * the caller's tenant does not have is `NOT_FOUND`.
 */
export function getTaskDetailQuery(deps: WorkQueryDeps) {
  const repos = createWorkRepos(deps.clock);
  return defineQuery({
    name: 'getTaskDetail',
    params: GetTaskDetailParams,
    kind: 'GET',
    result: TaskDetailView,
    permission: 'execution.read',
    // A caller without `execution.read` learns nothing, not even that the step exists.
    readPermission: 'execution.read',

    async resource(tx, params, ctx) {
      const step = await runtimeOf(deps).getStepView(tx, ctx, params.stepId);
      return stepResource(deps, tx, ctx, step);
    },

    async handler({ trusted, tx }, params) {
      const step = await runtimeOf(deps).getStepView(tx, trusted, params.stepId);
      const labels = deps.ir === undefined ? undefined : (await deps.ir.load(tx, step)).labels;
      const label = (key: string | undefined): string | undefined =>
        key === undefined ? undefined : labels?.[key];
      const instructions = label(step.node.instructions?.key);
      const open = await repos.assignments.openForStep(tx, step.tenantId, step.stepId);
      const performer = open.find((a) => a.kind === 'PERFORMER');
      // Materialized at activation under the pinned version and node (S11 design §3.1).
      const form =
        step.node.form === undefined
          ? undefined
          : await repos.forms.getLatestByKey(
              tx,
              step.tenantId,
              `ir:${step.procedure.versionId}:${step.nodeId}`,
            );
      const complete = await canComplete(deps, tx, trusted, step, performer);
      const decide =
        step.nodeType === 'approval'
          ? await canDecide(deps, tx, trusted, step, repos)
          : { action: no('NOT_AN_APPROVAL') };
      const slot = decide.policy?.slots[0];
      const dueAt = (performer ?? open[0])?.dueAt ?? undefined;
      return {
        stepId: step.stepId,
        runId: step.runId,
        nodeId: step.nodeId,
        nodeType: step.nodeType,
        state: step.state,
        stepRevision: step.stepRevision,
        title: label(step.node.title.key) ?? step.nodeId,
        ...(instructions === undefined ? {} : { instructions }),
        ...(dueAt === undefined ? {} : { dueAt }),
        ...(form === null || form === undefined
          ? {}
          : {
              form: {
                formId: form.id,
                definitionHash: form.definitionHash,
                definition: form.definition,
              },
            }),
        actions: { complete, decide: decide.action },
        ...(decide.policy === undefined || slot === undefined
          ? {}
          : {
              approval: {
                mode: 'SINGLE' as const,
                outcomes: [...decide.policy.outcomes],
                commentRequiredFor: [...decide.policy.commentRequiredFor],
                roleKey: slot.roleKey,
                resolved: decide.resolved ?? false,
                ...(decide.outcome === undefined
                  ? {}
                  : { outcome: decide.outcome as 'APPROVE' | 'REJECT' | 'REQUEST_CHANGES' }),
              },
            }),
        expected: {
          stepRevision: step.stepRevision,
          executionRevision: step.run.executionRevision,
          decisionRevision: step.run.decisionRevision,
          obligationRevision: step.run.obligationRevision,
          ...(form === null || form === undefined
            ? {}
            : { formDefinitionHash: form.definitionHash }),
        },
      };
    },
  });
}
