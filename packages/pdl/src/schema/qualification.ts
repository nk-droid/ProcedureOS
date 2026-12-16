import { CANONICAL_ENUMS } from '@procedureos/contracts';
import { z } from '../common/zod.js';
import {
  addPdlIssue,
  closedObject,
  ExprSchema,
  IdSchema,
  SemVerSchema,
  versionedRefSchema,
} from './refine.js';
import { DATETIME_UTC_PATTERN } from './types.js';

/**
 * Restriction policy, checkpoints, material change, decision authority, completion, change
 * response and effectivity (design §4.1.11–§4.1.15, T06-007). Semantics belong to S09/S13/S14.
 */

export const OBLIGATION_LIFECYCLES = ['execution_gate', 'qualification_condition'] as const;

export const RestrictionPolicySchema = closedObject({
  version: SemVerSchema,
  permittedUse: z.string().min(1).max(128),
  requireReceivingInspection: z.boolean(),
  requireNamedQualityOwner: z.boolean(),
  maximumValidityDays: z.int().min(1).max(3650),
  timeBasis: z.literal('authorized_disposition_effective_from'),
  sampleEffectiveFrom: z.enum([
    'trusted_final_decision_time',
    'separately_authorized_effective_time',
  ]),
  renewal: z.literal('explicit_authorized_new_disposition_only'),
  unresolvedFindingsRemainVisible: z.literal(true),
  effectivenessFollowUp: closedObject({
    lifecycle: z.enum(OBLIGATION_LIFECYCLES),
    attachedTo: z.literal('current_qualification_and_linked_capa_case'),
    owner: IdSchema,
    linkedCaseRequiredBeforeCompletion: z.boolean(),
    verificationRequiredForUnrestrictedUpgrade: z.boolean(),
  }).optional(),
});
export type RestrictionPolicy = z.output<typeof RestrictionPolicySchema>;

export const CHECKPOINTS = [
  'run_start',
  'controlled_approval',
  'qualification_decision',
  'external_application_if_configured',
] as const;

export const CheckpointDeclSchema = z.union([
  z.enum(CHECKPOINTS),
  closedObject({ checkpoint: z.enum(CHECKPOINTS), nodes: z.array(IdSchema).min(1).max(100) }),
]);
export type CheckpointDecl = z.output<typeof CheckpointDeclSchema>;

export const OnMaterialContextChangeSchema = closedObject({
  action: z.enum(['hold_affected_controlled_transition', 'route_to_context_review']),
  retainPriorEvidenceAndDecisions: z.literal(true),
  replan: z.literal('authorized_policy_disposition'),
});

export const DECISION_AUTHORITY_REQUIREMENTS = [
  'current_scope_and_decision_revision',
  'all_applicable_execution_gate_obligations_satisfied',
  'no_effective_blocking_hold',
  'disposition_permitted_by_approved_policy',
] as const;

export const DecisionAuthoritySchema = closedObject({
  mode: z.enum(CANONICAL_ENUMS.DecisionAuthorityMode),
  action: versionedRefSchema(['action']),
  requires: z.array(z.enum(DECISION_AUTHORITY_REQUIREMENTS)).max(4),
  externalEffectClaim: z.enum(['none', 'confirmed_by_adapter_readback']),
  externalAdapter: versionedRefSchema(['action']).optional(),
  consumingProcess: z.string().max(200).optional(),
});

export const CompletionSchema = closedObject({
  requireAllApplicableExecutionGateObligations: z.literal(true),
  requireFinalDecisionAcknowledgment: z.boolean().optional(),
  requireLinkedOngoingConditionsWithOwnerAndDueDate: z.boolean().optional(),
  fullQualificationOutcome: z.literal('QUALIFIED').optional(),
  restrictedQualificationOutcome: z.literal('QUALIFIED_WITH_RESTRICTIONS').optional(),
  exceptionGrantsQualification: z.literal(false),
  retainOpenFindingAndFollowUp: z.boolean().optional(),
});
export type Completion = z.output<typeof CompletionSchema>;

export const ChangeResponsePolicySchema = closedObject({
  version: SemVerSchema,
  unassessedMaterialDrift: z.enum(['hold_affected_final_decision', 'review_only']),
  continuation: z.literal('explicit_authorized_disposition'),
  completedHistory: z.literal('preserve'),
  currentQualification: z.literal('separate_impact_review'),
  migration: z.literal('approved_plan_bound_to_exact_revisions'),
});

const DateTimeSchema = z.string().regex(DATETIME_UTC_PATTERN);

/** Comparable form of an RFC 3339 UTC time: fraction padded to nanoseconds. */
function instantKey(value: string): string {
  const [whole = '', fraction = ''] = value.slice(0, -1).split('.');
  return `${whole}.${fraction.padEnd(9, '0')}`;
}

export const EffectivitySchema = closedObject({
  effectiveFrom: DateTimeSchema.optional(),
  effectiveUntil: DateTimeSchema.optional(),
  applicability: ExprSchema.optional(),
  supersedes: z.string().min(1).max(200).optional(),
}).check(
  z.superRefine((effectivity, ctx) => {
    const { effectiveFrom, effectiveUntil } = effectivity;
    if (effectiveFrom === undefined || effectiveUntil === undefined) return;
    if (instantKey(effectiveUntil) <= instantKey(effectiveFrom)) {
      addPdlIssue(
        ctx,
        'VALUE_OUT_OF_RANGE',
        'effectiveUntil must be after effectiveFrom.',
        ['effectiveUntil'],
        {
          min: effectiveFrom,
          max: '∞',
        },
      );
    }
  }),
);
