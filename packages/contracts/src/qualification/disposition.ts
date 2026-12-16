import { z } from 'zod';
import {
  DecisionAuthorityMode,
  ObligationLifecycle,
  ObligationStatus,
  QualificationDisposition,
} from '../enums.js';
import type { Instant } from '../time.js';
import { zId, zInstant } from '../validation/index.js';
import {
  ConditionBreachPolicy,
  DispositionContextState,
  QualificationRestrictionKind,
  ScopeResolutionStatus,
  ScopeReviewStatus,
} from './enums.js';
import {
  QualificationPrincipalRef,
  QualificationProcedurePolicy,
  RestrictionParameters,
  zQualificationAccountId,
} from './policy.js';
import type { QualificationCheckCode, QualificationReasonCode } from './reason-codes.js';

/*
 * The pure `checkDisposition` input and outcome (design §5.6, T13-015). The input holds facts only:
 * a model score, agent output or Jira status is never a field (S13-DR-044), and the strict schema
 * rejects one. The command and `QualificationGateway` evaluate the same function (S13-DR-033).
 */

const zHash = z
  .string()
  .max(71)
  .regex(/^sha256:[0-9a-f]{64}$/);
const zText = (max: number) => z.string().min(1).max(max);
const zObligationKey = z
  .string()
  .min(1)
  .max(128)
  .regex(/^[A-Za-z][A-Za-z0-9_.-]*$/);

/** The qualification scope of a decision, as the execution's context snapshot resolved it. */
export const DecisionScope = z.strictObject({
  scopeVersionId: zId('qsc'),
  scopeHash: zHash,
  identityKey: zHash,
  status: ScopeResolutionStatus,
  review: ScopeReviewStatus,
});
export type DecisionScope = z.output<typeof DecisionScope>;

/** The current record for the scope identity and authority mode, read under lock (T13-017). */
export const CurrentRecordView = z.strictObject({
  recordId: zId('qlr'),
  revision: z.int().min(1),
  runId: zId('run'),
  decisionId: zId('dec'),
  decisionRevision: z.int().min(0),
  disposition: QualificationDisposition,
  authorityMode: DecisionAuthorityMode,
  effectiveFrom: zInstant,
  effectiveUntil: zInstant.nullable(),
  validUntil: zInstant.nullable(),
  sandbox: z.boolean(),
});
export type CurrentRecordView = z.output<typeof CurrentRecordView>;

export const DispositionInput = z.strictObject({
  schema: z.literal('qualification-disposition-input@1'),
  policy: QualificationProcedurePolicy,
  /** Any disposition; step 1 rejects all but the two decidable ones. */
  requestedDisposition: QualificationDisposition,
  requestedValidUntil: zInstant.nullable(),
  expectedDecisionRevision: z.int().min(0),
  expectedObligationRevision: z.int().min(0),
  /** The scope version the decider saw; a different resolved scope is a stale request. */
  expectedScopeVersionId: zId('qsc'),
  decision: z.strictObject({
    runId: zId('run'),
    decisionId: zId('dec'),
    decisionRevision: z.int().min(0),
    obligationRevision: z.int().min(0),
    /** IR data; an unknown route fails closed. */
    route: zText(64),
    permittedDispositions: z.array(QualificationDisposition).max(8),
    matchedRuleIds: z.array(zText(128)).max(64),
  }),
  contextState: DispositionContextState,
  /** `null`: the execution has no resolved qualification scope. */
  scope: DecisionScope.nullable(),
  activeHoldIds: z.array(zText(64)).max(100),
  /**
   * The runtime's answer to "are the decision's prerequisite obligations satisfied?" with the keys
   * of the missing ones (S10 obligation statuses only; a Jira status counts for nothing).
   */
  prerequisites: z.strictObject({
    satisfied: z.boolean(),
    missingObligationKeys: z.array(zObligationKey).max(64),
  }),
  /** The run's applicable obligation instances as S10 cleared them. */
  obligations: z
    .array(
      z.strictObject({
        obligationId: zId('obl'),
        key: zObligationKey,
        lifecycle: ObligationLifecycle,
        status: ObligationStatus,
      }),
    )
    .max(256),
  /** Recorded approvals of the run (S11 input fact). */
  approvals: z
    .array(
      z.strictObject({
        approvalId: zText(64),
        roleKey: zObligationKey,
        approverAccountId: zQualificationAccountId,
        decidedAt: zInstant,
      }),
    )
    .max(64),
  /** The named quality owner and whether they hold the policy role at `at`. */
  namedQualityOwner: z
    .strictObject({ accountId: zQualificationAccountId, holdsRole: z.boolean() })
    .nullable(),
  restrictionInputs: z.strictObject({ receivingInspectionPlanRef: zText(200).nullable() }),
  conditionFollowUps: z
    .array(
      z.strictObject({
        obligationKey: zObligationKey,
        capaLinkId: zText(64).nullable(),
        jiraIssueId: zText(64).nullable(),
        dueAt: zInstant.nullable(),
      }),
    )
    .max(32),
  /** Open finding keys the decision's context named (S13-DR-049). */
  findingKeys: z.array(zText(128)).max(100),
  /** Earliest expiry of the evidence bounding the decision (S12 input fact). */
  evidenceExpiry: zInstant.nullable(),
  supersedesRecordId: zId('qlr').nullable(),
  current: CurrentRecordView.nullable(),
  decider: z.strictObject({ accountId: zQualificationAccountId }),
  sandbox: z.boolean(),
  /** Trusted decision time (D-22): the record's `effectiveFrom`. */
  at: zInstant,
});
export type DispositionInput = z.output<typeof DispositionInput>;

/** A restriction or ongoing condition the decision instantiates (S13-DR-047). */
export const DerivedRestriction = z.strictObject({
  kind: QualificationRestrictionKind,
  parameters: RestrictionParameters,
  /** Path in the restriction policy, e.g. `restrictionPolicy/permittedUse`. */
  policyRuleRef: zText(200),
  owner: QualificationPrincipalRef,
  validUntil: zInstant,
  condition: z
    .strictObject({
      obligationId: zId('obl'),
      obligationKey: zObligationKey,
      dueAt: zInstant,
      breachPolicy: ConditionBreachPolicy,
      followUp: z.strictObject({
        capaLinkId: zText(64).optional(),
        jiraIssueId: zText(64).optional(),
      }),
    })
    .nullable(),
});
export type DerivedRestriction = z.output<typeof DerivedRestriction>;

export const DispositionDerivation = z.strictObject({
  disposition: z.enum(['QUALIFIED', 'QUALIFIED_WITH_RESTRICTIONS']),
  effectiveFrom: zInstant,
  validUntil: zInstant.nullable(),
  restrictions: z.array(DerivedRestriction).max(32),
  /** The current record this decision supersedes, ended at `effectiveUntil`. */
  supersede: z
    .strictObject({
      recordId: zId('qlr'),
      expectedRevision: z.int().min(1),
      effectiveUntil: zInstant,
    })
    .nullable(),
});
export type DispositionDerivation = z.output<typeof DispositionDerivation>;

export type DispositionOutcome =
  | {
      readonly permitted: true;
      readonly reasons: readonly [];
      readonly derived: DispositionDerivation;
    }
  | {
      readonly permitted: false;
      /** The first failing step in the fixed order. */
      readonly code: QualificationCheckCode;
      /** Every failing step's reasons, in order. */
      readonly reasons: readonly QualificationReasonCode[];
      /** Keys of the unsatisfied prerequisite obligations, sorted; empty when none. */
      readonly missingObligationKeys: readonly string[];
    };

/** What the gateway reads back for a record S13 wrote in the caller's transaction. */
export type StoredDecision = {
  readonly input: DispositionInput;
  readonly record: {
    readonly recordId: string;
    readonly runId: string;
    readonly decisionId: string;
    readonly decisionRevision: number;
    readonly obligationRevision: number;
    readonly scopeVersionId: string;
    readonly scopeHash: string;
    readonly disposition: QualificationDisposition;
    readonly isCurrent: boolean;
    readonly effectiveFrom: Instant;
    readonly validUntil: Instant | null;
    readonly restrictionCount: number;
    readonly authorityMode: DecisionAuthorityMode;
  };
};
