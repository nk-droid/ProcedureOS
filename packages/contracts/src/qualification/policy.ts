import { z } from 'zod';
import { DecisionAuthorityMode, ObligationLifecycle } from '../enums.js';
import { zId, zIsoDuration } from '../validation/index.js';
import {
  ConditionBreachPolicy,
  PermittedUse,
  QualificationRestrictionKind,
  RestrictedRouteRole,
} from './enums.js';

/*
 * The pinned policy a qualification decision is checked against (design §3.10, §5.6; SRS §8.5).
 * Policy constants (7 days, roles) come from the published procedure version's IR, never from code
 * (S13-DR-088). Shapes are strict: a field the policy model does not know fails closed.
 */

const SEMVER = /^(0|[1-9]\d{0,8})\.(0|[1-9]\d{0,8})\.(0|[1-9]\d{0,8})$/;
const zSemver = z.string().max(32).regex(SEMVER);
export const zQualificationAccountId = z.string().min(1).max(128);
const zRoleKey = z
  .string()
  .min(1)
  .max(128)
  .regex(/^[A-Za-z][A-Za-z0-9_.-]*$/);
const zObligationKey = zRoleKey;
const zRef = z.string().min(1).max(200);

/** Who acted or owns something (design §3.10 `PrincipalRef`). */
export const QualificationPrincipalRef = z.discriminatedUnion('type', [
  z.strictObject({ type: z.literal('USER'), accountId: zQualificationAccountId }),
  z.strictObject({
    type: z.literal('SYSTEM_JOB'),
    jobKey: z.string().min(1).max(128),
    onBehalfOf: zQualificationAccountId.optional(),
  }),
]);
export type QualificationPrincipalRef = z.output<typeof QualificationPrincipalRef>;

/**
 * The IR's `restrictionPolicy` (PDL `RestrictionPolicySchema`, SRS §8.5), as the compiler copies it
 * into the canonical IR.
 */
export const RestrictionPolicyV1 = z.strictObject({
  version: zSemver,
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
  effectivenessFollowUp: z
    .strictObject({
      lifecycle: z.enum(['execution_gate', 'qualification_condition']),
      attachedTo: z.literal('current_qualification_and_linked_capa_case'),
      owner: zRoleKey,
      linkedCaseRequiredBeforeCompletion: z.boolean(),
      verificationRequiredForUnrestrictedUpgrade: z.boolean(),
    })
    .optional(),
});
export type RestrictionPolicyV1 = z.output<typeof RestrictionPolicyV1>;

/** Typed restriction parameters (design §3.10, S13-DR-046). `CUSTOM_TYPED` is R2. */
export const RestrictionParameters = z.discriminatedUnion('kind', [
  z.strictObject({ kind: z.literal('PERMITTED_USE'), use: PermittedUse }),
  z.strictObject({
    kind: z.literal('RECEIVING_INSPECTION_REQUIRED'),
    inspectionPlanRef: zRef.optional(),
    samplingLevel: z.string().min(1).max(64).optional(),
  }),
  z.strictObject({
    kind: z.literal('NAMED_QUALITY_OWNER'),
    roleKey: zRoleKey,
    accountId: zQualificationAccountId,
  }),
  z.strictObject({
    kind: z.literal('QUANTITY_LIMIT'),
    maxUnits: z
      .string()
      .max(40)
      .regex(/^(?:0|[1-9]\d*)(?:\.\d+)?$/),
    unit: z.string().min(1).max(32),
  }),
  z.strictObject({ kind: z.literal('LOT_LIMIT'), maxLots: z.int().min(1).max(1_000_000) }),
  z.strictObject({
    kind: z.literal('EFFECTIVENESS_FOLLOW_UP'),
    findingKeys: z.array(z.string().min(1).max(128)).max(100),
    capaRefs: z.array(zRef).min(1).max(20),
    verificationContractRef: zRef,
  }),
]);
export type RestrictionParameters = z.output<typeof RestrictionParameters>;

/**
 * The decision authority pinned from the procedure version and copied to every record (S13-DR-065,
 * design §3.10 `AuthorityBindingV1`). Field names follow the IR's `decisionAuthority`.
 */
export const AuthorityBindingV1 = z.strictObject({
  schema: z.literal('authority-binding@1'),
  mode: DecisionAuthorityMode,
  actionRef: zRef,
  actionHash: z.string().max(71),
  requires: z.array(z.string().min(1).max(64)).max(8),
  externalEffectClaim: z.enum(['NONE', 'CONFIRMED_BY_ADAPTER_READBACK']),
  externalAdapterRef: zRef.nullable(),
  /** `null` when the procedure declares none; internal records are then labeled as such. */
  consumingProcess: z.string().min(1).max(200).nullable(),
  procedureVersionId: zId('pv'),
  /** Server-generated authority boundary label (S13-DR-066). */
  boundaryLabel: z.string().min(1).max(200),
});
export type AuthorityBindingV1 = z.output<typeof AuthorityBindingV1>;

/** A restricted-route gate the policy requires (S13-DR-036), by obligation key. */
export const RestrictedRouteRequirement = z.strictObject({
  obligationKey: zObligationKey,
  role: RestrictedRouteRole,
  /** The IR approval role that satisfies it; `null` for evidence gates. */
  approvalRoleKey: zRoleKey.nullable(),
});
export type RestrictedRouteRequirement = z.output<typeof RestrictedRouteRequirement>;

/** An ongoing qualification condition the IR declares (`QUALIFICATION_CONDITION` obligations). */
export const ConditionDeclaration = z.strictObject({
  obligationKey: zObligationKey,
  lifecycle: ObligationLifecycle,
  ownerRoleKey: zRoleKey.nullable(),
  dueWithin: zIsoDuration.nullable(),
  breachPolicy: ConditionBreachPolicy,
  restrictionKind: QualificationRestrictionKind,
  verificationContractRef: zRef.nullable(),
});
export type ConditionDeclaration = z.output<typeof ConditionDeclaration>;

/**
 * Everything S13 reads from one pinned procedure version (T13-014): restriction policy, authority,
 * the restricted-route gates and the ongoing conditions. Stored with the decision so the gateway
 * re-checks against exactly the same policy (S13-DR-033).
 */
export const QualificationProcedurePolicy = z.strictObject({
  schema: z.literal('qualification-procedure-policy@1'),
  procedureVersionId: zId('pv'),
  /** e.g. `restriction-policy@1.0.0`; `null` when the procedure declares no restriction policy. */
  restrictionPolicyRef: z.string().min(1).max(200).nullable(),
  restrictionPolicy: RestrictionPolicyV1.nullable(),
  authority: AuthorityBindingV1,
  restrictedRoute: z.array(RestrictedRouteRequirement).max(32),
  conditions: z.array(ConditionDeclaration).max(32),
  /** The IR role a named quality owner must hold, with its role-mapping key. */
  namedQualityOwnerRole: z
    .strictObject({ roleKey: zRoleKey, mappingKey: z.string().min(1).max(200) })
    .nullable(),
  /** Approval roles whose approvers may not record the decision (S13-DR-030). */
  independentReviewerRoleKeys: z.array(zRoleKey).max(16),
});
export type QualificationProcedurePolicy = z.output<typeof QualificationProcedurePolicy>;

/** Reads a procedure's qualification policy; failures fail closed with reason codes. */
export type ProcedurePolicyRead =
  | { readonly ok: true; readonly policy: QualificationProcedurePolicy }
  | {
      readonly ok: false;
      readonly reasons: readonly ('POLICY_MISSING' | 'POLICY_UNSUPPORTED')[];
      readonly paths: readonly string[];
    };
