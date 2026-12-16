import type {
  AuthzFacts,
  ExecutionFacts,
  HumanStepView,
  Instant,
  PrefixedId,
  ProcedureAuthzPolicies,
} from '@procedureos/contracts';
import type { ApprovalPolicy, ApprovalSlot } from '@procedureos/contracts/work';
import {
  aggregate,
  compatOf,
  requiredApprovals,
  wouldResolveApprove,
} from './approval-aggregate.js';
import type { AggregateRecord } from './approval-aggregate.js';

/*
 * SoD facts (T11-007; S11-DR-036/037, IAM-005). S11 only assembles them: S03's evaluator and its
 * SoD rules (`REQUESTER_SELF_APPROVAL`, `PERFORMER_SOLE_APPROVER`, `GROUP_PROXY_WITHOUT_GRANT`,
 * `DISTINCT_APPROVERS`) decide. The facts contract is S03's `APPROVAL` and `STEP` `AuthzFacts`.
 */

type ExecutionView = Pick<HumanStepView, 'runId' | 'procedure' | 'run'>;

/** The account that asked for the run: the requester, else whoever initiated it (if a user). */
export const requesterOf = (step: Pick<HumanStepView, 'run'>): string | undefined =>
  step.run.requesterAccountId ?? step.run.initiatedBy.accountId;

/** The procedure's SoD policy as S03 reads it (`ExecutionFacts.policies`). */
export const procedurePoliciesOf = (
  policy: Pick<ApprovalPolicy, 'sod'>,
): ProcedureAuthzPolicies => ({
  requesterSelfApproval: policy.sod.requesterSelfApproval,
  evidencePerformerSoleApproval: policy.sod.evidencePerformerSoleApproval,
});

/**
 * The execution facts of a step's run. Without a requester the initiator stands in; without
 * either (an app-initiated run) both are empty, which matches no account, so the requester rule
 * does not apply.
 */
export function executionFactsOf(
  step: ExecutionView,
  policies: ProcedureAuthzPolicies,
  participantAccountIds: readonly string[] = [],
): ExecutionFacts {
  const initiator = step.run.initiatedBy.accountId ?? '';
  return {
    runId: step.runId,
    procedureId: step.procedure.procedureId,
    versionId: step.procedure.versionId,
    requesterAccountId: requesterOf(step) ?? '',
    initiatorAccountId: initiator,
    ownerAccountIds: [],
    participantAccountIds: [...participantAccountIds],
    procedureOwnerAccountIds: [],
    policies,
  };
}

/** The obligations an approval covers, as the run instantiated them. */
export const coveredObligationIds = (
  step: Pick<HumanStepView, 'obligations'>,
  policy: Pick<ApprovalPolicy, 'coversObligationKeys'>,
): PrefixedId<'obl'>[] =>
  step.obligations
    .filter((o) => policy.coversObligationKeys.includes(o.key))
    .map((o) => o.obligationId);

export type EvidenceSubmitter = { readonly obligationId: string; readonly accountId: string };

/**
 * Everyone who did the work an approval covers (S11-DR-036): completers of earlier steps linked
 * to a covered obligation or named in `sod.forbidPerformersOf`, and the submitters of evidence
 * for a covered obligation. Sorted and distinct.
 */
export function coveredPerformers(
  step: Pick<HumanStepView, 'performerFacts' | 'obligations'>,
  policy: Pick<ApprovalPolicy, 'coversObligationKeys' | 'forbidPerformersOf'>,
  submitters: readonly EvidenceSubmitter[],
): string[] {
  const covered = new Set(coveredObligationIds(step, policy));
  const accounts = new Set<string>();
  for (const fact of step.performerFacts) {
    if (
      policy.forbidPerformersOf.includes(fact.nodeId) ||
      fact.obligationKeys.some((key) => policy.coversObligationKeys.includes(key))
    ) {
      accounts.add(fact.accountId);
    }
  }
  for (const submitter of submitters) {
    if (covered.has(submitter.obligationId as PrefixedId<'obl'>)) accounts.add(submitter.accountId);
  }
  return [...accounts].sort();
}

/** What an approval's SoD rested on; stored on the approval record (S11-DR-026). */
export type ApprovalSodSummary = {
  readonly requesterAccountId: string | null;
  readonly performerAccountIds: readonly string[];
  readonly priorApproverAccountIds: readonly string[];
  readonly wouldBeSoleApprover: boolean;
  readonly requiredApprovals: number;
  readonly policy: ProcedureAuthzPolicies & { readonly distinctApprovers: boolean };
};

export type ApprovalFactsInput = {
  readonly step: Pick<
    HumanStepView,
    'runId' | 'stepId' | 'nodeId' | 'procedure' | 'run' | 'obligations' | 'performerFacts'
  >;
  readonly policy: ApprovalPolicy;
  readonly slot: ApprovalSlot;
  readonly actorAccountId: string;
  /** Every record of this step attempt. */
  readonly records: readonly AggregateRecord[];
  /** Evidence submitters of the covered obligations (`EvidenceLookup.listSubmitters`). */
  readonly submitters: readonly EvidenceSubmitter[];
  /** Counted approvers of the run's other approval nodes, by node (`DISTINCT_APPROVERS`). */
  readonly approversOfRelatedNodes?: Readonly<Record<string, readonly string[]>>;
  /**
   * The covered obligations' compatibility; from the clearance in the decision transaction,
   * otherwise from the step view.
   */
  readonly obligations?: readonly {
    readonly key: string;
    readonly compatibleSinceDecisionRevision: number;
  }[];
  /** The run's participants as S10 counts them, for the read permission on the approval. */
  readonly participantAccountIds?: readonly string[];
  readonly now: Instant;
};

export type ApprovalFacts = {
  /** S03 `APPROVAL` facts for `authorize(ctx, 'approval.decide', {kind: 'APPROVAL', id: stepId})`. */
  readonly facts: AuthzFacts;
  readonly sod: ApprovalSodSummary;
};

/**
 * The facts S03 evaluates for `approval.decide` at decision time (S11 design §5.4 `sodFacts`):
 * the slot's role binding, the run's requester and initiator, the covered performers, the
 * approvals counted so far and the procedure's SoD policy. Pure.
 *
 * S03's `PERFORMER_SOLE_APPROVER` derives "would be the sole approver" (S11-DR-037) from
 * `requiredApprovals`, `existingApprovals` and `coveredPerformerAccountIds`; the summary repeats
 * S11's own reading of it for the record.
 */
export function buildApprovalFacts(input: ApprovalFactsInput): ApprovalFacts {
  const { step, policy, slot, actorAccountId } = input;
  const performers = coveredPerformers(step, policy, input.submitters);
  const compat = compatOf(policy, input.obligations ?? step.obligations);
  const state = aggregate(policy, [...input.records], compat);
  const counted = input.records.filter((r) =>
    state.countedApprovalRecordIds.includes(r.id as never),
  );
  const required = requiredApprovals(policy);
  const actorIsPerformer = performers.includes(actorAccountId);
  const nonPerformerApprove = counted.some(
    (r) => r.outcome === 'APPROVE' && !performers.includes(r.actorAccountId),
  );
  const resolvesApprove = wouldResolveApprove(policy, input.records, compat, {
    slotKey: slot.slotKey,
    actor: actorAccountId,
    decisionRevision: step.run.decisionRevision,
  });
  const policies = procedurePoliciesOf(policy);
  const execution = executionFactsOf(step, policies, input.participantAccountIds);
  const facts: AuthzFacts = {
    kind: 'APPROVAL',
    stepId: step.stepId,
    nodeId: step.nodeId,
    approvalRoleBinding: `role-mapping:${slot.mappingKey}`,
    requiredApprovals: required,
    existingApprovals: counted.map((r) => ({
      accountId: r.actorAccountId,
      outcome: r.outcome ?? 'APPROVE',
    })),
    coveredPerformerAccountIds: performers,
    approversOfRelatedNodes: input.approversOfRelatedNodes ?? {},
    execution,
    loadedAt: input.now,
    loadedBy: 'work',
  };
  return {
    facts,
    sod: {
      requesterAccountId: requesterOf(step) ?? null,
      performerAccountIds: performers,
      priorApproverAccountIds: [...new Set(counted.map((r) => r.actorAccountId))].sort(),
      wouldBeSoleApprover:
        actorIsPerformer && (required === 1 || (resolvesApprove && !nonPerformerApprove)),
      requiredApprovals: required,
      policy: { ...policies, distinctApprovers: policy.distinctApprovers },
    },
  };
}

/**
 * `STEP` facts for the step-level check of `checkActor` (S11 design §5.4): the actor as assignee,
 * who performed earlier steps, and the run's requester and initiator with the procedure's SoD
 * policy when the caller has it. Pure.
 */
export function buildStepActorFacts(input: {
  readonly step: HumanStepView;
  readonly actorAccountId: string;
  readonly roleBinding?: string;
  readonly policies?: ProcedureAuthzPolicies;
  readonly now: Instant;
}): AuthzFacts {
  const { step } = input;
  return {
    kind: 'STEP',
    stepId: step.stepId,
    nodeId: step.nodeId,
    assigneeAccountIds: [input.actorAccountId],
    ...(input.roleBinding === undefined ? {} : { taskRoleBinding: input.roleBinding }),
    performerAccountIds: [...new Set(step.performerFacts.map((f) => f.accountId))].sort(),
    execution: executionFactsOf(step, input.policies ?? {}),
    loadedAt: input.now,
    loadedBy: 'work',
  };
}
