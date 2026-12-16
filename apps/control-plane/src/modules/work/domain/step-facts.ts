import type { ExecutionFacts, HumanStepView, Instant } from '@procedureos/contracts';
import type { AuthzFacts } from '@procedureos/contracts';

/**
 * `STEP` facts for the step-level check of `checkActor` (S11 design §5.4): the actor as assignee,
 * who performed earlier steps, and the run's requester and initiator. Pure. Procedure policies
 * are left empty here: the SoD rules that read them govern `approval.decide`, whose facts are
 * assembled separately (T11-007).
 */
export function buildStepPerformFacts(input: {
  readonly step: HumanStepView;
  readonly actorAccountId: string;
  readonly roleBinding?: string;
  readonly now: Instant;
}): AuthzFacts {
  const { step } = input;
  const initiator = step.run.initiatedBy.accountId ?? '';
  const execution: ExecutionFacts = {
    runId: step.runId,
    procedureId: step.procedure.procedureId,
    versionId: step.procedure.versionId,
    requesterAccountId: step.run.requesterAccountId ?? initiator,
    initiatorAccountId: initiator,
    ownerAccountIds: [],
    participantAccountIds: [],
    procedureOwnerAccountIds: [],
    policies: {},
  };
  return {
    kind: 'STEP',
    stepId: step.stepId,
    nodeId: step.nodeId,
    assigneeAccountIds: [input.actorAccountId],
    ...(input.roleBinding === undefined ? {} : { taskRoleBinding: input.roleBinding }),
    performerAccountIds: [...new Set(step.performerFacts.map((f) => f.accountId))],
    execution,
    loadedAt: input.now,
    loadedBy: 'work',
  };
}
