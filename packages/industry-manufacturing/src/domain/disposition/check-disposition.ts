import { DecisionRoute } from '@procedureos/contracts';
import type {
  DispositionInput,
  DispositionOutcome,
  QualificationCheckCode,
  QualificationReasonCode,
  RestrictedRouteRequirement,
} from '@procedureos/contracts';
import { resolveConflict } from './conflicts.js';
import { deriveValidity } from './derive-validity.js';
import type { Validity } from './derive-validity.js';
import { instantiateRestrictions, planConditions } from './restrictions.js';
import type { ConditionPlan } from './restrictions.js';

/*
 * The pure, ordered disposition check (design §5.6, T13-015, S13-DR-032..039, S13-DR-044). The
 * command and `QualificationGateway` evaluate this one function on the same input. Steps run in a
 * fixed order; the outcome's code is the first failing step's and its reasons are every failing
 * step's, in order. The input holds facts only: no model score, agent output or Jira status.
 *
 * The order follows the design's steps, aligned with the runtime's rejection precedence
 * (S10-DR-064: SOD_VIOLATION › DECISION_SUPERSEDED › CONFLICT_STALE_REVISION › CONTEXT_* /
 * SCOPE_AMBIGUOUS › HOLD_ACTIVE › OBLIGATION_UNSATISFIED):
 *
 *  1 decidable disposition                          → DISPOSITION_NOT_PERMITTED
 *  2 decider independent of the reviewers (S13-DR-030) → SOD_VIOLATION
 *  3 decision and obligation revisions               → DECISION_SUPERSEDED
 *  4 scope version the decider saw (S10-DR-070)      → CONFLICT_STALE_REVISION
 *  5 resolved, reviewed scope                        → SCOPE_AMBIGUOUS
 *  6 complete context                                → CONTEXT_INCOMPLETE | CONTEXT_STALE | CONTEXT_CONFLICT
 *  7 route is not CONTEXT_REVIEW, not HOLD, known, and permits the disposition
 *                                                    → DISPOSITION_NOT_PERMITTED
 *  8 no active hold                                  → HOLD_ACTIVE
 *  9 prerequisite obligations satisfied              → OBLIGATION_UNSATISFIED (+ missing keys)
 * 10 restricted: containment evidenced (not waived), approvals, quality owner, conditions,
 *    validity ≤ policy maximum                       → DISPOSITION_NOT_PERMITTED
 * 11 unrestricted: validity bounded                  → DISPOSITION_NOT_PERMITTED
 * 12 no conflicting effective record                 → CONFLICT_STALE_REVISION
 * 13 internal authority only in R1                   → ADAPTER_CAPABILITY_INSUFFICIENT
 */

type Failure = {
  readonly code: QualificationCheckCode;
  readonly reasons: QualificationReasonCode[];
};

const DECIDABLE = new Set(['QUALIFIED', 'QUALIFIED_WITH_RESTRICTIONS']);
const KNOWN_ROUTES = new Set<string>(DecisionRoute.options);
const GATE_DONE = new Set(['SATISFIED', 'WAIVED']);
const CONTEXT_CODES = {
  INCOMPLETE: 'CONTEXT_INCOMPLETE',
  STALE: 'CONTEXT_STALE',
  CONFLICT: 'CONTEXT_CONFLICT',
} as const;
const MISSING_APPROVAL: Record<RestrictedRouteRequirement['role'], QualificationReasonCode> = {
  CONTAINMENT: 'CONTAINMENT_NOT_EVIDENCED',
  INDEPENDENT_REVIEW: 'INDEPENDENT_REVIEW_MISSING',
  COMPLIANCE_REVIEW: 'COMPLIANCE_REVIEW_MISSING',
  RESTRICTED_DISPOSITION_APPROVAL: 'RESTRICTED_DISPOSITION_APPROVAL_MISSING',
};

/**
 * Step 9: the unsatisfied prerequisite obligations, by key: the runtime's report and every
 * execution gate of the run not `SATISFIED` or `WAIVED`, whichever names more (fail closed).
 */
function unsatisfiedPrerequisites(input: DispositionInput): string[] {
  const keys = new Set(input.prerequisites.missingObligationKeys);
  for (const o of input.obligations) {
    if (o.lifecycle === 'EXECUTION_GATE' && !GATE_DONE.has(o.status)) keys.add(o.key);
  }
  return [...keys].sort();
}

/** Step 7: the decision's route must permit the requested disposition. */
function routeReasons(input: DispositionInput): QualificationReasonCode[] {
  const { route, permittedDispositions } = input.decision;
  if (route === 'CONTEXT_REVIEW') return ['CONTEXT_REVIEW_ROUTE'];
  if (route === 'HOLD') return ['NON_WAIVABLE_FINDING'];
  if (!KNOWN_ROUTES.has(route)) return ['UNKNOWN_ROUTE'];
  return permittedDispositions.includes(input.requestedDisposition)
    ? []
    : ['ROUTE_DISALLOWS_DISPOSITION'];
}

/** Step 10a: every restricted-route gate is met by evidence or a recorded approval, not a waiver. */
function restrictedRouteReasons(input: DispositionInput): QualificationReasonCode[] {
  const reasons: QualificationReasonCode[] = [];
  for (const requirement of input.policy.restrictedRoute) {
    const instances = input.obligations.filter(
      (o) => o.key === requirement.obligationKey && o.lifecycle === 'EXECUTION_GATE',
    );
    const waived = instances.some((o) => o.status === 'WAIVED');
    const satisfied = instances.length > 0 && instances.every((o) => o.status === 'SATISFIED');
    if (requirement.role === 'CONTAINMENT') {
      if (waived) reasons.push('CONTAINMENT_WAIVED_NOT_ALLOWED');
      else if (!satisfied) reasons.push('CONTAINMENT_NOT_EVIDENCED');
      continue;
    }
    const approved = input.approvals.some((a) => a.roleKey === requirement.approvalRoleKey);
    if (!satisfied || !approved) reasons.push(MISSING_APPROVAL[requirement.role]);
  }
  return reasons;
}

type Restricted = {
  readonly reasons: QualificationReasonCode[];
  readonly validity: Validity;
  readonly conditions: readonly ConditionPlan[];
};

/** Step 10: the restricted disposition's gates, owner, conditions and validity. */
function restrictedChecks(input: DispositionInput): Restricted {
  const policy = input.policy.restrictionPolicy;
  if (policy === null) {
    return {
      reasons: ['POLICY_MISSING'],
      validity: { ok: false, reason: 'VALIDITY_UNBOUNDED' },
      conditions: [],
    };
  }
  const reasons = restrictedRouteReasons(input);
  if (policy.requireNamedQualityOwner) {
    const owner = input.namedQualityOwner;
    if (owner === null || !owner.holdsRole || input.policy.namedQualityOwnerRole === null) {
      reasons.push('QUALITY_OWNER_UNRESOLVED');
    }
  }
  const validity = deriveValidity({
    at: input.at,
    maximumValidityDays: policy.maximumValidityDays,
    evidenceExpiry: input.evidenceExpiry,
    requestedValidUntil: input.requestedValidUntil,
    openEnded: false,
  });
  const conditions =
    validity.ok && validity.validUntil !== null ? planConditions(input, validity.validUntil) : [];
  for (const plan of conditions) if (!plan.ok) reasons.push(...plan.reasons);
  if (!validity.ok) reasons.push(validity.reason);
  return { reasons, validity, conditions };
}

/** The ordered check (design §5.6). Deterministic; never reads the clock. */
export function checkDisposition(input: DispositionInput): DispositionOutcome {
  const failures: Failure[] = [];
  const fail = (code: QualificationCheckCode, reasons: QualificationReasonCode[]) => {
    if (reasons.length > 0) failures.push({ code, reasons });
  };
  const requested = input.requestedDisposition;
  const decidable = DECIDABLE.has(requested);
  const decision = input.decision;

  // 1
  fail('DISPOSITION_NOT_PERMITTED', decidable ? [] : ['DISPOSITION_NOT_DECIDABLE']);
  // 2
  const reviewers = new Set(input.policy.independentReviewerRoleKeys);
  fail(
    'SOD_VIOLATION',
    input.approvals.some(
      (a) => reviewers.has(a.roleKey) && a.approverAccountId === input.decider.accountId,
    )
      ? ['DECIDER_NOT_INDEPENDENT']
      : [],
  );
  // 3
  fail(
    'DECISION_SUPERSEDED',
    decision.decisionRevision !== input.expectedDecisionRevision ||
      decision.obligationRevision !== input.expectedObligationRevision
      ? ['DECISION_REVISION_CHANGED']
      : [],
  );
  // 4
  const scope = input.scope;
  fail(
    'CONFLICT_STALE_REVISION',
    scope !== null && scope.scopeVersionId !== input.expectedScopeVersionId
      ? ['SCOPE_CHANGED']
      : [],
  );
  // 5
  fail(
    'SCOPE_AMBIGUOUS',
    scope === null
      ? ['SCOPE_MISSING']
      : scope.status !== 'RESOLVED'
        ? ['SCOPE_UNRESOLVED_DIMENSION']
        : scope.review !== 'AUTO_RESOLVED' && scope.review !== 'APPROVED'
          ? ['SCOPE_NOT_APPROVED']
          : [],
  );
  // 6
  if (input.contextState !== 'COMPLETE') {
    const code = CONTEXT_CODES[input.contextState];
    fail(code, [code]);
  }
  // 7
  fail('DISPOSITION_NOT_PERMITTED', routeReasons(input));
  // 8
  fail('HOLD_ACTIVE', input.activeHoldIds.length > 0 ? ['HOLD_ACTIVE'] : []);
  // 9
  const missingObligationKeys = unsatisfiedPrerequisites(input);
  fail(
    'OBLIGATION_UNSATISFIED',
    missingObligationKeys.length > 0 || !input.prerequisites.satisfied
      ? ['EXECUTION_GATE_UNSATISFIED']
      : [],
  );

  // 10–11
  let validity: Validity | null = null;
  let conditions: readonly ConditionPlan[] = [];
  if (requested === 'QUALIFIED_WITH_RESTRICTIONS') {
    const restricted = restrictedChecks(input);
    fail('DISPOSITION_NOT_PERMITTED', restricted.reasons);
    validity = restricted.validity;
    conditions = restricted.conditions;
  } else if (requested === 'QUALIFIED') {
    // Unrestricted: bounded by evidence expiry or the requested end; R1 has no open-ended policy.
    validity = deriveValidity({
      at: input.at,
      maximumValidityDays: null,
      evidenceExpiry: input.evidenceExpiry,
      requestedValidUntil: input.requestedValidUntil,
      openEnded: false,
    });
    fail('DISPOSITION_NOT_PERMITTED', validity.ok ? [] : [validity.reason]);
  }

  // 12
  let supersede = null;
  if (decidable && validity?.ok === true) {
    const conflict = resolveConflict({
      current: input.current,
      supersedesRecordId: input.supersedesRecordId,
      decisionId: decision.decisionId,
      decisionRevision: decision.decisionRevision,
      authorityMode: input.policy.authority.mode,
      sandbox: input.sandbox,
      effectiveFrom: validity.effectiveFrom,
      validUntil: validity.validUntil,
    });
    if (conflict.ok) supersede = conflict.supersede;
    else fail('CONFLICT_STALE_REVISION', [...conflict.reasons]);
  }
  // 13
  fail(
    'ADAPTER_CAPABILITY_INSUFFICIENT',
    input.policy.authority.mode === 'EXTERNAL_SYSTEM' ? ['EXTERNAL_AUTHORITY_NOT_SUPPORTED'] : [],
  );

  const [first] = failures;
  if (first !== undefined) {
    return {
      permitted: false,
      code: first.code,
      reasons: failures.flatMap((f) => f.reasons),
      missingObligationKeys,
    };
  }
  if (validity === null || !validity.ok || !decidable) {
    // Unreachable: a decidable request with a valid validity reaches here only.
    return {
      permitted: false,
      code: 'DISPOSITION_NOT_PERMITTED',
      reasons: ['DISPOSITION_NOT_DECIDABLE'],
      missingObligationKeys,
    };
  }
  const planned = conditions.filter((c): c is Extract<ConditionPlan, { ok: true }> => c.ok);
  const restrictions =
    requested === 'QUALIFIED_WITH_RESTRICTIONS' && validity.validUntil !== null
      ? instantiateRestrictions(input, validity.validUntil, planned)
      : [];
  return {
    permitted: true,
    reasons: [],
    derived: {
      disposition: requested as 'QUALIFIED' | 'QUALIFIED_WITH_RESTRICTIONS',
      effectiveFrom: validity.effectiveFrom,
      validUntil: validity.validUntil,
      restrictions,
      supersede,
    },
  };
}
