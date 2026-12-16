import type {
  ConditionDeclaration,
  DerivedRestriction,
  DispositionInput,
  Instant,
  PermittedUse,
  QualificationProcedurePolicy,
  QualificationReasonCode,
} from '@procedureos/contracts';
import { addCapped, instantMillis } from './derive-validity.js';
import { EFFECTIVENESS_VERIFICATION_CONTRACT, durationMillis } from './policy-model.js';

/*
 * Restriction instantiation (T13-014, S13-DR-046/047/052): the typed restrictions and ongoing
 * conditions a restricted disposition carries, in a fixed order (permitted use, receiving
 * inspection, named quality owner, then each condition in IR order). Every restriction ends with
 * the record. Pure: owners, cases and dates are inputs.
 */

type FollowUp = DispositionInput['conditionFollowUps'][number];
type ObligationInstance = DispositionInput['obligations'][number];

/** One ongoing condition, resolved against the run's obligation instances and follow-ups. */
export type ConditionPlan =
  | {
      readonly ok: true;
      readonly declaration: ConditionDeclaration;
      readonly obligation: ObligationInstance;
      readonly followUp: FollowUp;
      readonly dueAt: Instant;
    }
  | {
      readonly ok: false;
      readonly reasons: readonly QualificationReasonCode[];
    };

/**
 * Resolves each declared condition (S13-DR-047/048): the run must carry its
 * `QUALIFICATION_CONDITION` obligation, a linked case (CAPA link or Jira issue) must be named, and
 * its due date falls after the decision and no later than the record's end. Without an explicit
 * due date it is `at + dueWithin`, capped at the record's end.
 */
export function planConditions(
  input: DispositionInput,
  validUntil: Instant,
): readonly ConditionPlan[] {
  return input.policy.conditions.map((declaration) => {
    const reasons: QualificationReasonCode[] = [];
    const obligation = [...input.obligations]
      .filter(
        (o) => o.key === declaration.obligationKey && o.lifecycle === 'QUALIFICATION_CONDITION',
      )
      .sort((a, b) => (a.obligationId < b.obligationId ? -1 : 1))[0];
    if (obligation === undefined) reasons.push('CONDITION_OBLIGATION_MISSING');
    const followUp = input.conditionFollowUps.find(
      (f) => f.obligationKey === declaration.obligationKey,
    );
    if (followUp === undefined || (followUp.capaLinkId === null && followUp.jiraIssueId === null)) {
      reasons.push('CONDITION_CASE_MISSING');
    }
    const dueAt = conditionDueAt(input.at, declaration, followUp?.dueAt ?? null, validUntil);
    if (dueAt === null) reasons.push('CONDITION_DUE_INVALID');
    if (
      obligation === undefined ||
      followUp === undefined ||
      dueAt === null ||
      reasons.length > 0
    ) {
      return { ok: false, reasons };
    }
    return { ok: true, declaration, obligation, followUp, dueAt };
  });
}

function conditionDueAt(
  at: Instant,
  declaration: ConditionDeclaration,
  requested: Instant | null,
  validUntil: Instant,
): Instant | null {
  if (requested !== null) {
    const due = instantMillis(requested);
    return due > instantMillis(at) && due <= instantMillis(validUntil) ? requested : null;
  }
  if (declaration.dueWithin === null) return validUntil;
  const millis = durationMillis(declaration.dueWithin);
  return millis === null || millis <= 0 ? null : addCapped(at, millis, validUntil);
}

/** The restriction kinds the policy requires, in instantiation order. */
export function restrictionCount(policy: QualificationProcedurePolicy): number {
  const rp = policy.restrictionPolicy;
  if (rp === null) return 0;
  return (
    1 +
    (rp.requireReceivingInspection ? 1 : 0) +
    (rp.requireNamedQualityOwner ? 1 : 0) +
    policy.conditions.length
  );
}

/**
 * The restrictions of a permitted restricted disposition. Call only once the check has passed:
 * the restriction policy is present, the named quality owner resolved and every condition planned.
 */
export function instantiateRestrictions(
  input: DispositionInput,
  validUntil: Instant,
  conditions: readonly Extract<ConditionPlan, { ok: true }>[],
): DerivedRestriction[] {
  const policy = input.policy;
  const rp = policy.restrictionPolicy;
  if (rp === null) return [];
  const decider = { type: 'USER', accountId: input.decider.accountId } as const;
  const restrictions: DerivedRestriction[] = [
    {
      kind: 'PERMITTED_USE',
      parameters: { kind: 'PERMITTED_USE', use: rp.permittedUse.toUpperCase() as PermittedUse },
      policyRuleRef: 'restrictionPolicy/permittedUse',
      owner: decider,
      validUntil,
      condition: null,
    },
  ];
  if (rp.requireReceivingInspection) {
    const plan = input.restrictionInputs.receivingInspectionPlanRef;
    restrictions.push({
      kind: 'RECEIVING_INSPECTION_REQUIRED',
      parameters: {
        kind: 'RECEIVING_INSPECTION_REQUIRED',
        ...(plan === null ? {} : { inspectionPlanRef: plan }),
      },
      policyRuleRef: 'restrictionPolicy/requireReceivingInspection',
      owner: decider,
      validUntil,
      condition: null,
    });
  }
  const owner = input.namedQualityOwner;
  const ownerRole = policy.namedQualityOwnerRole;
  if (rp.requireNamedQualityOwner && owner !== null && ownerRole !== null) {
    restrictions.push({
      kind: 'NAMED_QUALITY_OWNER',
      parameters: {
        kind: 'NAMED_QUALITY_OWNER',
        roleKey: ownerRole.roleKey,
        accountId: owner.accountId,
      },
      policyRuleRef: 'restrictionPolicy/requireNamedQualityOwner',
      owner: { type: 'USER', accountId: owner.accountId },
      validUntil,
      condition: null,
    });
  }
  for (const plan of conditions) {
    const { declaration, followUp } = plan;
    const caseRef =
      followUp.capaLinkId ??
      (followUp.jiraIssueId === null ? null : `jira-issue:${followUp.jiraIssueId}`);
    restrictions.push({
      kind: 'EFFECTIVENESS_FOLLOW_UP',
      parameters: {
        kind: 'EFFECTIVENESS_FOLLOW_UP',
        findingKeys: [...new Set(input.findingKeys)].sort(),
        capaRefs: caseRef === null ? [] : [caseRef],
        verificationContractRef:
          declaration.verificationContractRef ?? EFFECTIVENESS_VERIFICATION_CONTRACT,
      },
      policyRuleRef: `obligations/${declaration.obligationKey}`,
      // The decider owns the condition on the restricted route (the IR's control owner role).
      owner: decider,
      validUntil,
      condition: {
        obligationId: plan.obligation.obligationId,
        obligationKey: declaration.obligationKey,
        dueAt: plan.dueAt,
        breachPolicy: declaration.breachPolicy,
        followUp: {
          ...(followUp.capaLinkId === null ? {} : { capaLinkId: followUp.capaLinkId }),
          ...(followUp.jiraIssueId === null ? {} : { jiraIssueId: followUp.jiraIssueId }),
        },
      },
    });
  }
  return restrictions;
}
