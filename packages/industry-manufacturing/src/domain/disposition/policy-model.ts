import { ProcedureIRSchema } from '@procedureos/compiler';
import {
  AuthorityBindingV1,
  EXTERNAL_PENDING_BOUNDARY_LABEL,
  INTERNAL_RECORD_BOUNDARY_LABEL,
  PermittedUse,
  QualificationProcedurePolicy,
  RestrictionPolicyV1,
  parseIsoDuration,
} from '@procedureos/contracts';
import type {
  ConditionBreachPolicy,
  ConditionDeclaration,
  DecisionAuthorityMode,
  ProcedurePolicyRead,
  RestrictedRouteRequirement,
} from '@procedureos/contracts';
import { z } from 'zod';

/*
 * Reads the qualification policy of a pinned procedure version from its canonical IR (T13-014,
 * S13-DR-088): the restriction policy, the decision authority, the restricted-route gates and the
 * ongoing conditions. Policy constants (7 days, roles) come from the IR, never from code. Anything
 * the model does not understand fails closed with `POLICY_UNSUPPORTED`.
 */

const IR = ProcedureIRSchema.shape;

/** The IR sections S13 reads; other sections are ignored. */
const QualificationIRView = z.object({
  roles: IR.roles,
  policies: IR.policies,
  qualificationScope: IR.qualificationScope,
  decisionRules: IR.decisionRules,
  obligations: IR.obligations,
  restrictionPolicy: IR.restrictionPolicy,
  decisionAuthority: IR.decisionAuthority,
});
export type QualificationIRView = z.output<typeof QualificationIRView>;
type IRObligation = QualificationIRView['obligations'][number];

/** The decidable dispositions the IR's rule outcomes may permit. */
const RESTRICTED = 'QUALIFIED_WITH_RESTRICTIONS';

/** PDL `breachPolicy` → `ConditionBreachPolicy`; none declared fails closed (design §3.4). */
const BREACH_POLICIES: Readonly<Record<string, ConditionBreachPolicy>> = {
  HOLD_QUALIFICATION: 'ON_HOLD',
  OPEN_REQUALIFICATION: 'REQUALIFY',
  NOTIFY_OWNER: 'NOTIFY_ONLY',
};
export const DEFAULT_BREACH_POLICY: ConditionBreachPolicy = 'ON_HOLD_AND_REQUALIFY';

/**
 * The evidence contract that verifies an effectiveness follow-up when the obligation names none:
 * the manufacturing package's CAPA effectiveness contract.
 */
export const EFFECTIVENESS_VERIFICATION_CONTRACT = 'evidence:capa-effectiveness@1.0.0';

/** The authority boundary label a record of the mode carries (S13-DR-066). */
export function boundaryLabelFor(mode: DecisionAuthorityMode): string {
  return mode === 'INTERNAL_RECORD'
    ? INTERNAL_RECORD_BOUNDARY_LABEL
    : EXTERNAL_PENDING_BOUNDARY_LABEL;
}

/** Parses the IR sections S13 reads; `null` with the failing paths when they do not parse. */
export function qualificationIRView(
  ir: unknown,
): { ok: true; view: QualificationIRView } | { ok: false; paths: string[] } {
  const parsed = QualificationIRView.safeParse(ir);
  if (parsed.success) return { ok: true, view: parsed.data };
  const paths = parsed.error.issues.map((issue) => `/${issue.path.map(String).join('/')}`);
  return { ok: false, paths: [...new Set(paths)].sort() };
}

/** Rule IDs whose TRUE outcome permits a restricted disposition (the restricted route). */
function restrictedRuleIds(view: QualificationIRView): Set<string> {
  const rules = view.decisionRules?.rules ?? [];
  return new Set(
    rules
      .filter((rule) => rule.outcomes.TRUE.permittedDispositions.includes(RESTRICTED))
      .map((rule) => rule.id),
  );
}

const activatedOnRestrictedRoute = (obligation: IRObligation, rules: ReadonlySet<string>) =>
  obligation.applicability.kind === 'ACTIVATED_BY_RULE' &&
  obligation.applicability.activatedBy.some((id) => rules.has(id));

/**
 * The part a restricted-route gate plays (S13-DR-036), from the IR's structure: an evidence-only
 * gate is containment; the approval by the owner of the route's ongoing conditions is the
 * restricted-disposition approval; an approval the procedure's separation-of-duties rules keep
 * apart from that approval is the independent review; any other approval is the compliance review.
 */
function restrictedRoute(
  view: QualificationIRView,
  gates: readonly IRObligation[],
  conditionOwners: ReadonlySet<string>,
): RestrictedRouteRequirement[] {
  const decisive = gates.find(
    (g) => g.satisfiedBy.approvalRole !== null && conditionOwners.has(g.satisfiedBy.approvalRole),
  );
  const separated = new Set(
    view.policies.separationOfDuties
      .filter((rule) => decisive !== undefined && rule.nodes.includes(decisive.satisfiedBy.node))
      .flatMap((rule) => rule.nodes),
  );
  return gates.map((gate) => {
    const approvalRoleKey = gate.satisfiedBy.approvalRole;
    if (approvalRoleKey === null) {
      return { obligationKey: gate.id, role: 'CONTAINMENT', approvalRoleKey: null };
    }
    const role =
      gate === decisive
        ? 'RESTRICTED_DISPOSITION_APPROVAL'
        : separated.has(gate.satisfiedBy.node)
          ? 'INDEPENDENT_REVIEW'
          : 'COMPLIANCE_REVIEW';
    return { obligationKey: gate.id, role, approvalRoleKey };
  });
}

/**
 * Reads the qualification policy of a pinned procedure version (T13-014). Fails closed:
 * `POLICY_MISSING` when the procedure declares no decision authority, `POLICY_UNSUPPORTED` when a
 * section does not parse or uses a value R1 does not support.
 */
export function readProcedurePolicy(ir: unknown, procedureVersionId: string): ProcedurePolicyRead {
  const parsed = qualificationIRView(ir);
  if (!parsed.ok) return { ok: false, reasons: ['POLICY_UNSUPPORTED'], paths: parsed.paths };
  const view = parsed.view;
  const authority = view.decisionAuthority;
  if (authority === null) {
    return { ok: false, reasons: ['POLICY_MISSING'], paths: ['/decisionAuthority'] };
  }
  const unsupported: string[] = [];

  const policy =
    view.restrictionPolicy === null ? null : RestrictionPolicyV1.safeParse(view.restrictionPolicy);
  if (policy !== null && !policy.success) unsupported.push('/restrictionPolicy');
  const restrictionPolicy = policy?.success === true ? policy.data : null;
  if (restrictionPolicy !== null) {
    // R1 takes effect at the trusted decision time only (D-22).
    if (restrictionPolicy.sampleEffectiveFrom !== 'trusted_final_decision_time') {
      unsupported.push('/restrictionPolicy/sampleEffectiveFrom');
    }
    if (!PermittedUse.safeParse(restrictionPolicy.permittedUse.toUpperCase()).success) {
      unsupported.push('/restrictionPolicy/permittedUse');
    }
  }

  const rules = restrictedRuleIds(view);
  const onRoute = view.obligations.filter((o) => activatedOnRestrictedRoute(o, rules));
  const gates = onRoute.filter((o) => o.lifecycle === 'EXECUTION_GATE');
  const conditionObligations = onRoute.filter((o) => o.lifecycle === 'QUALIFICATION_CONDITION');

  const conditions: ConditionDeclaration[] = [];
  for (const obligation of conditionObligations) {
    const path = `/obligations/${obligation.id}`;
    const breach =
      obligation.breachPolicy === null
        ? DEFAULT_BREACH_POLICY
        : BREACH_POLICIES[obligation.breachPolicy];
    if (breach === undefined) unsupported.push(`${path}/breachPolicy`);
    const due = obligation.dueWithin === null ? null : parseIsoDuration(obligation.dueWithin);
    if (due !== null && (!due.ok || durationMillis(due.value) === null)) {
      unsupported.push(`${path}/dueWithin`);
    }
    conditions.push({
      obligationKey: obligation.id,
      lifecycle: obligation.lifecycle,
      ownerRoleKey: obligation.owner,
      dueWithin: due?.ok === true ? due.value : null,
      breachPolicy: breach ?? DEFAULT_BREACH_POLICY,
      restrictionKind: 'EFFECTIVENESS_FOLLOW_UP',
      verificationContractRef:
        obligation.satisfiedBy.evidenceContract ?? EFFECTIVENESS_VERIFICATION_CONTRACT,
    });
  }
  // The restriction policy's own follow-up is the owner of last resort.
  const followUpOwner = restrictionPolicy?.effectivenessFollowUp?.owner;
  const conditionOwners = new Set(
    [...conditionObligations.map((o) => o.owner), followUpOwner].filter(
      (owner): owner is string => owner !== null && owner !== undefined,
    ),
  );
  const route = restrictedRoute(view, gates, conditionOwners);

  const reviewer = route.find((r) => r.role === 'INDEPENDENT_REVIEW');
  const reviewerRole = view.roles.find((role) => role.key === reviewer?.approvalRoleKey);
  const independentReviewerRoleKeys = route.flatMap((r) =>
    r.role === 'INDEPENDENT_REVIEW' && r.approvalRoleKey !== null ? [r.approvalRoleKey] : [],
  );

  if (unsupported.length > 0) {
    return { ok: false, reasons: ['POLICY_UNSUPPORTED'], paths: [...new Set(unsupported)].sort() };
  }
  const binding = AuthorityBindingV1.safeParse({
    schema: 'authority-binding@1',
    mode: authority.mode,
    actionRef: authority.actionRef,
    actionHash: authority.actionHash,
    requires: authority.requires,
    externalEffectClaim: authority.externalEffectClaim,
    externalAdapterRef: authority.externalAdapterRef,
    consumingProcess: authority.consumingProcess,
    procedureVersionId,
    boundaryLabel: boundaryLabelFor(authority.mode),
  });
  if (!binding.success) {
    return { ok: false, reasons: ['POLICY_UNSUPPORTED'], paths: ['/decisionAuthority'] };
  }
  const result = QualificationProcedurePolicy.safeParse({
    schema: 'qualification-procedure-policy@1',
    procedureVersionId,
    restrictionPolicyRef:
      restrictionPolicy === null ? null : `restriction-policy@${restrictionPolicy.version}`,
    restrictionPolicy,
    authority: binding.data,
    restrictedRoute: route,
    conditions,
    namedQualityOwnerRole:
      reviewerRole === undefined
        ? null
        : { roleKey: reviewerRole.key, mappingKey: reviewerRole.mappingKey },
    independentReviewerRoleKeys,
  });
  if (!result.success) return { ok: false, reasons: ['POLICY_UNSUPPORTED'], paths: ['/'] };
  return { ok: true, policy: result.data };
}

const DURATION = /^P(?:(\d+)W)?(?:(\d+)D)?(?:T(?:(\d+)H)?(?:(\d+)M)?(?:(\d+)S)?)?$/;

/**
 * An ISO-8601 duration in milliseconds, for exact units only (weeks, days, hours, minutes, whole
 * seconds; days are 24 h in UTC). Years and months have no fixed length: `null`.
 */
export function durationMillis(duration: string): number | null {
  const match = DURATION.exec(duration);
  if (match === null || duration === 'P' || duration.endsWith('T')) return null;
  // An absent group is `undefined`, which `Number` turns into NaN.
  const [weeks = 0, days = 0, hours = 0, minutes = 0, seconds = 0] = match
    .slice(1)
    .map((v) => Number(v))
    .map((n) => (Number.isNaN(n) ? 0 : n));
  return ((((weeks * 7 + days) * 24 + hours) * 60 + minutes) * 60 + seconds) * 1000;
}
