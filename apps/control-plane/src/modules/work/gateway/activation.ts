import type { HumanActivationResult, HumanStepView, StepClosure, Tx } from '@procedureos/contracts';
import { TaskAssigned } from '@procedureos/contracts/work';
import type { AssignmentClosedReason, AssignmentPolicy } from '@procedureos/contracts/work';
import { DomainRejection } from '@procedureos/kernel';
import { planAssignment } from '../domain/assignment-plan.js';
import type { AssignmentPlan } from '../domain/assignment-plan.js';
import { dueAt } from '../domain/due-dates.js';
import { adaptHumanNode } from '../domain/ir-adapter.js';
import { HumanPolicyError } from '../domain/policy-error.js';
import type { ApprovalPolicy } from '@procedureos/contracts/work';
import type { WorkGatewayDeps } from '../ports/index.js';
import type { AssignmentRecord, NewAssignment } from '../repo/assignments.repo.js';
import type { WorkRepos } from './repos.js';

/** The account that asked for the run: the requester, else whoever initiated it. */
export const requesterOf = (step: HumanStepView): string | undefined =>
  step.run.requesterAccountId ?? step.run.initiatedBy.accountId;

type Slot = {
  readonly slotKey: string;
  readonly kind: 'PERFORMER' | 'APPROVER';
  readonly policy: AssignmentPolicy;
};

function resultFrom(step: HumanStepView, rows: readonly AssignmentRecord[]): HumanActivationResult {
  const [first] = rows;
  const status =
    step.nodeType === 'approval'
      ? 'APPROVAL_OPEN'
      : first?.assigneeKind === 'POOL' && first.status === 'POOL_OPEN'
        ? 'POOL_OPEN'
        : 'ASSIGNED';
  return {
    status,
    assignmentIds: rows.map((r) => r.id),
    ...(first?.dueAt === undefined || first.dueAt === null ? {} : { dueAt: first.dueAt }),
    slotCount: rows.length,
  };
}

/** Accounts a slot's reviewer may not be: the requester and the performers of covered work. */
function barredApprovers(step: HumanStepView, policy: ApprovalPolicy): ReadonlySet<string> {
  const barred = new Set<string>();
  if (policy.sod.requesterSelfApproval === 'forbidden') {
    const requester = requesterOf(step);
    if (requester !== undefined) barred.add(requester);
  }
  for (const fact of step.performerFacts) {
    const covered = fact.obligationKeys.some((key) => policy.coversObligationKeys.includes(key));
    if (
      policy.forbidPerformersOf.includes(fact.nodeId) ||
      (policy.sod.evidencePerformerSoleApproval === 'forbidden' && covered)
    ) {
      barred.add(fact.accountId);
    }
  }
  return barred;
}

/**
 * `onStepActivated` (design §5.4): adapt the IR policies, materialize the form, plan and insert
 * the assignments, set due dates and enqueue `TaskAssigned`, all in S10's transaction. A replay
 * returns the open assignments. An IR shape the adapter does not understand throws
 * `DEPENDENCY_UNAVAILABLE`, so S10 blocks the step.
 */
export async function activateStep(
  deps: WorkGatewayDeps,
  repos: WorkRepos,
  tx: Tx,
  step: HumanStepView,
): Promise<HumanActivationResult> {
  const existing = await repos.assignments.openForStep(tx, step.tenantId, step.stepId);
  if (existing.length > 0) return resultFrom(step, existing);

  const now = deps.clock.now();
  const ctx = await deps.ir.load(tx, step);
  let adapted;
  try {
    adapted = adaptHumanNode(step, ctx);
  } catch (error) {
    if (error instanceof HumanPolicyError) {
      throw new DomainRejection('DEPENDENCY_UNAVAILABLE', {
        reason: `HUMAN_POLICY_${error.reason}`,
      });
    }
    throw error;
  }

  const slots: Slot[] =
    adapted.approval !== undefined
      ? adapted.approval.slots.map((slot) => ({
          slotKey: slot.slotKey,
          kind: 'APPROVER' as const,
          policy: {
            kind: 'ROLE' as const,
            roleKey: slot.roleKey,
            mappingKey: slot.mappingKey,
            autoAssignSingleMember: true,
          },
        }))
      : adapted.assignment !== undefined
        ? [{ slotKey: 'main', kind: 'PERFORMER' as const, policy: adapted.assignment }]
        : [];
  if (slots.length === 0) {
    throw new DomainRejection('DEPENDENCY_UNAVAILABLE', { reason: 'HUMAN_POLICY_NO_SLOTS' });
  }
  const barred =
    adapted.approval === undefined ? new Set<string>() : barredApprovers(step, adapted.approval);

  const plans: { slot: Slot; plan: AssignmentPlan }[] = [];
  for (const slot of slots) {
    let candidates: { accountId: string }[] = [];
    if (slot.policy.kind === 'ROLE') {
      const resolved = await deps.roles.resolve(tx, step.tenantId, slot.policy.mappingKey, now);
      candidates =
        resolved.status === 'UNMAPPED'
          ? []
          : resolved.users
              .filter((u) => u.active && !barred.has(u.accountId))
              .map((u) => ({ accountId: u.accountId }));
    }
    const requester = requesterOf(step);
    const plan = planAssignment({
      policy: slot.policy,
      candidates,
      ...(requester === undefined ? {} : { requesterAccountId: requester }),
      variables: Object.fromEntries(
        Object.entries(step.visibleVariables).map(([key, value]) => [
          key,
          'v' in value ? value.v : null,
        ]),
      ),
    });
    if (plan.kind === 'NONE') return { status: 'NO_ELIGIBLE_ASSIGNEE', assignmentIds: [] };
    plans.push({ slot, plan });
  }

  const due = adapted.dueIn === undefined ? null : dueAt(now, adapted.dueIn);
  const rows: NewAssignment[] = plans.map(({ slot, plan }) => {
    const pooled = plan.kind === 'POOL';
    const role = slot.policy.kind === 'ROLE' ? slot.policy : undefined;
    return {
      id: deps.ids.next('asg'),
      runId: step.runId,
      stepId: step.stepId,
      nodeId: step.nodeId,
      attempt: step.attempt,
      kind: slot.kind,
      slotKey: slot.slotKey,
      stageIndex: 0,
      assigneeKind: pooled ? 'POOL' : 'USER',
      assigneeAccountId: plan.kind === 'USER' ? plan.accountId : null,
      poolRoleKey: pooled ? (role?.roleKey ?? null) : null,
      poolMappingKey: pooled ? (role?.mappingKey ?? null) : null,
      dueAt: due,
      source: step.priorAttemptStepId === undefined ? 'POLICY' : 'REWORK',
      status: pooled ? 'POOL_OPEN' : 'ASSIGNED',
      display: {
        procedureId: step.procedure.procedureId,
        procedureDisplayName: step.procedure.displayName,
        versionLabel: step.procedure.versionLabel,
        stepTitleKey: step.node.title.key,
        nodeType: step.nodeType,
        ...(step.run.scopeLabel === undefined ? {} : { scopeLabel: step.run.scopeLabel }),
      },
      stepRevisionSeen: step.stepRevision,
      decisionRevisionAtActivation: step.run.decisionRevision,
      dataOrigin: step.run.dataOrigin,
      ...(step.run.namespace === undefined ? {} : { namespace: step.run.namespace }),
      sandbox: step.run.dataOrigin === 'SANDBOX',
    };
  });

  if (adapted.form !== undefined) {
    await repos.forms.materialize(tx, step.tenantId, {
      id: deps.ids.next('frm'),
      formKey: adapted.form.formKey,
      formVersion: adapted.form.formVersion,
      procedureVersionId: step.procedure.versionId,
      nodeId: step.nodeId,
      definition: adapted.form.definition,
      definitionHash: adapted.form.definitionHash,
      dataOrigin: step.run.dataOrigin,
      ...(step.run.namespace === undefined ? {} : { namespace: step.run.namespace }),
    });
  }
  for (const row of rows) {
    await repos.assignments.insert(tx, step.tenantId, row);
    await deps.outbox.enqueue(tx, {
      eventType: TaskAssigned.type,
      schemaVersion: TaskAssigned.schemaVersion,
      aggregate: { type: 'assignment', id: row.id, revision: 1 },
      data: {
        runId: step.runId,
        stepId: step.stepId,
        nodeId: step.nodeId,
        assignmentId: row.id,
        kind: row.kind,
        assigneeKind: row.assigneeKind,
        ...(row.assigneeAccountId === null ? {} : { assigneeAccountId: row.assigneeAccountId }),
        ...(row.poolRoleKey === null ? {} : { poolRoleKey: row.poolRoleKey }),
        slotKey: row.slotKey,
        stageIndex: row.stageIndex,
        ...(row.dueAt === null ? {} : { dueAt: row.dueAt }),
        source: row.source,
      },
      occurredAt: now,
      tenantId: step.tenantId,
      dataOrigin: step.run.dataOrigin,
      ...(step.run.namespace === undefined ? {} : { namespace: step.run.namespace }),
    });
  }
  return resultFrom(
    step,
    rows.map((row) => ({ ...row, claimedByAccountId: null, closedReason: null, revision: 1 })),
  );
}

const CLOSED_BY: Readonly<Record<StepClosure['reason'], AssignmentClosedReason>> = {
  COMPLETED: 'COMPLETED',
  CANCELLED: 'CANCELLED',
  SKIPPED: 'SKIPPED',
  WAIVED: 'WAIVED',
  REOPENED: 'REOPENED',
  MIGRATED: 'MIGRATED',
  RUN_TERMINAL: 'RUN_TERMINAL',
  OUTCOME_RESOLVED: 'RESOLVED_BY_OTHERS',
};

/**
 * `onStepClosed`: a completed step completes its open assignments; any other closure cancels
 * them with the reason (A7/A8). Closing twice is a no-op.
 */
export async function closeStep(
  repos: Pick<WorkRepos, 'assignments'>,
  tx: Tx,
  step: HumanStepView,
  closure: StepClosure,
): Promise<void> {
  await repos.assignments.closeOpenForStep(
    tx,
    step.tenantId,
    step.stepId,
    closure.reason === 'COMPLETED' ? 'COMPLETED' : 'CANCELLED',
    CLOSED_BY[closure.reason],
  );
}
