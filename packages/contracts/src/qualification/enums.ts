import { z } from 'zod';

/**
 * S13 module enums (design §12 P2). The S00 §9 enums S13 uses (`QualificationDisposition`,
 * `DecisionAuthorityMode`, `ExternalApplicationStatus`, `QualificationSubjectKind`, …) stay in
 * `../enums.ts`. Every enum here is `@proposed` until PRG-CC approves it (T13-001).
 */

/**
 * Typed restriction kinds (S13-DR-046). `CUSTOM_TYPED` is R2 (T13-044): no R1 policy instantiates
 * it.
 * @proposed
 */
export const QUALIFICATION_RESTRICTION_KINDS = [
  'PERMITTED_USE',
  'RECEIVING_INSPECTION_REQUIRED',
  'NAMED_QUALITY_OWNER',
  'QUANTITY_LIMIT',
  'LOT_LIMIT',
  'EFFECTIVENESS_FOLLOW_UP',
  'CUSTOM_TYPED',
] as const;
export const QualificationRestrictionKind = z.enum(QUALIFICATION_RESTRICTION_KINDS);
export type QualificationRestrictionKind = z.infer<typeof QualificationRestrictionKind>;

/** @proposed */
export const QUALIFICATION_RESTRICTION_STATUSES = [
  'ACTIVE',
  'SATISFIED',
  'BREACHED',
  'EXPIRED',
  'SUPERSEDED',
] as const;
export const QualificationRestrictionStatus = z.enum(QUALIFICATION_RESTRICTION_STATUSES);
export type QualificationRestrictionStatus = z.infer<typeof QualificationRestrictionStatus>;

/**
 * What a breached ongoing condition does (design §3.4). PDL `breachPolicy` maps onto it:
 * `HOLD_QUALIFICATION` → `ON_HOLD`, `OPEN_REQUALIFICATION` → `REQUALIFY`, `NOTIFY_OWNER` →
 * `NOTIFY_ONLY`; none declared → `ON_HOLD_AND_REQUALIFY` (fail closed).
 * @proposed
 */
export const CONDITION_BREACH_POLICIES = [
  'ON_HOLD',
  'REQUALIFY',
  'ON_HOLD_AND_REQUALIFY',
  'NOTIFY_ONLY',
] as const;
export const ConditionBreachPolicy = z.enum(CONDITION_BREACH_POLICIES);
export type ConditionBreachPolicy = z.infer<typeof ConditionBreachPolicy>;

/** @proposed */
export const SCOPE_RESOLUTION_STATUSES = ['RESOLVED', 'AMBIGUOUS', 'UNRESOLVED'] as const;
export const ScopeResolutionStatus = z.enum(SCOPE_RESOLUTION_STATUSES);
export type ScopeResolutionStatus = z.infer<typeof ScopeResolutionStatus>;

/** @proposed */
export const SCOPE_REVIEW_STATUSES = ['AUTO_RESOLVED', 'PROPOSED', 'APPROVED', 'REJECTED'] as const;
export const ScopeReviewStatus = z.enum(SCOPE_REVIEW_STATUSES);
export type ScopeReviewStatus = z.infer<typeof ScopeReviewStatus>;

/**
 * `PERMITTED_USE` values; the PDL vocabulary key is the lower-case form (`pilot_supply_only`).
 * @proposed
 */
export const PERMITTED_USES = [
  'PILOT_SUPPLY_ONLY',
  'ENGINEERING_SAMPLES_ONLY',
  'PRODUCTION',
] as const;
export const PermittedUse = z.enum(PERMITTED_USES);
export type PermittedUse = z.infer<typeof PermittedUse>;

/** The dispositions `recordQualificationDecision` may request (S13-DR-034). */
export const DECIDABLE_DISPOSITIONS = ['QUALIFIED', 'QUALIFIED_WITH_RESTRICTIONS'] as const;
export const DecidableDisposition = z.enum(DECIDABLE_DISPOSITIONS);
export type DecidableDisposition = z.infer<typeof DecidableDisposition>;

/**
 * The part a restricted-route execution gate plays (S13-DR-036): containment must be satisfied by
 * accepted evidence, the reviews and the restricted-disposition approval by recorded approvals.
 * @proposed
 */
export const RESTRICTED_ROUTE_ROLES = [
  'CONTAINMENT',
  'INDEPENDENT_REVIEW',
  'COMPLIANCE_REVIEW',
  'RESTRICTED_DISPOSITION_APPROVAL',
] as const;
export const RestrictedRouteRole = z.enum(RESTRICTED_ROUTE_ROLES);
export type RestrictedRouteRole = z.infer<typeof RestrictedRouteRole>;

/** A context snapshot's state as the disposition check reads it (design §5.6 step 4). */
export const DISPOSITION_CONTEXT_STATES = ['COMPLETE', 'INCOMPLETE', 'STALE', 'CONFLICT'] as const;
export const DispositionContextState = z.enum(DISPOSITION_CONTEXT_STATES);
export type DispositionContextState = z.infer<typeof DispositionContextState>;
