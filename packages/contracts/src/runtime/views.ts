import { z } from 'zod';
import { PRINCIPAL_TYPES } from '../context.js';
import {
  AccessContext,
  BlockReasonCode,
  CoverageState,
  DecisionAuthorityMode,
  ExecutionState,
  ExternalApplicationStatus,
  FactState,
  NodeType,
  ObligationLifecycle,
  ObligationStatus,
  ProvenanceClass,
  QualificationDisposition,
  QueryMethod,
  StepState,
  VerificationStatus,
} from '../enums.js';
import { SHA256_PATTERN } from '../hash.js';
import type { Sha256 } from '../hash.js';
import { zId, zInstant, zJsonValue, zKey } from '../validation/index.js';
import {
  CheckpointOutcome,
  DecisionEvaluationKind,
  DecisionInputExclusionReason,
  ExecutionTerminalOutcome,
  NextActionKind,
  ObligationActivationState,
  ObligationApplicability,
  ObligationReusePolicy,
  ObligationReviewReason,
  RuleResult,
  RuntimeCheckpointKind,
  RuntimeDataOrigin,
  StepActivationKind,
  StepSkipReasonKind,
} from './enums.js';

/*
 * Shared JSON shapes (S10 design §3.8) and read views (design §4.2, S10-DR-101). Views carry IDs,
 * codes, hashes and enum values only: decision records hold fact values and are read through S05
 * permission filtering (IF-18), never returned raw by S10 queries (INV-11).
 */

/** `sha256:<64 hex>` (S00 §8.4). */
export const zRuntimeHash = z.string().max(71).regex(SHA256_PATTERN) as unknown as z.ZodType<
  Sha256,
  string
>;

const zMessageKey = z
  .string()
  .max(128)
  .regex(/^pos\./);
const zAccountId = z.string().min(1).max(128);
/** Route, outcome and disposition values come from IR data (D-24), never from S10 code. */
const zRouteValue = z
  .string()
  .min(1)
  .max(64)
  .regex(/^[A-Za-z][A-Za-z0-9_]*$/);
const zNodeId = z
  .string()
  .min(1)
  .max(128)
  .regex(/^[A-Za-z][A-Za-z0-9_.-]*$/);

/** A procedure key as S09 stores it (`procedureos.manufacturing.supplier-quality`). */
export const zProcedureKey = z
  .string()
  .min(1)
  .max(128)
  .regex(/^[A-Za-z][A-Za-z0-9._-]*$/);

/** Semver of a published version (`1.0.0`). */
export const zVersionLabel = z
  .string()
  .min(5)
  .max(64)
  .regex(/^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(?:-[0-9A-Za-z.-]+)?$/);

/** IR node ID. */
export const zRuntimeNodeId = zNodeId;
/** IR route, outcome or obligation key value. */
export const zRuntimeRouteValue = zRouteValue;

/** Who did something, without names (design §3.1 `initiated_by`). */
export const ExecutionPrincipalRef = z.strictObject({
  type: z.enum(PRINCIPAL_TYPES),
  accountId: zAccountId.optional(),
});
export type ExecutionPrincipalRef = z.output<typeof ExecutionPrincipalRef>;

/**
 * Why a run or step cannot progress (S10-DR-014, design §5.6): IDs only, no restricted titles.
 * `resumeState` is the actionable step state to return to when the block clears (S10 §5.2 S14).
 */
export const BlockReason = z.strictObject({
  code: BlockReasonCode,
  messageKey: zMessageKey,
  responsibleRoleKey: zKey.optional(),
  nextAction: NextActionKind,
  refs: z.strictObject({
    holdIds: z.array(zId('hld')).max(50).optional(),
    obligationIds: z.array(zId('obl')).max(200).optional(),
    sourceKeys: z.array(zKey).max(50).optional(),
    stepIds: z.array(zId('stp')).max(200).optional(),
  }),
  resumeState: StepState.optional(),
});
export type BlockReason = z.output<typeof BlockReason>;

/** The facts that activated an obligation (S10-DR-028). */
export const SupportingFacts = z.strictObject({
  inputNames: z.array(zKey).max(64),
  factIds: z.array(z.string().min(1).max(64)).max(256),
  valuesHash: zRuntimeHash,
  snapshotId: zId('css').nullable(),
});
export type SupportingFacts = z.output<typeof SupportingFacts>;

/** Where an activated obligation's authority comes from (S10-DR-028). */
export const GoverningSource = z.strictObject({
  clauseRef: z.string().min(1).max(256).optional(),
  configRationale: z.string().min(1).max(2000).optional(),
  ruleProvenance: z.string().min(1).max(512),
});
export type GoverningSource = z.output<typeof GoverningSource>;

/**
 * One typed decision input (S10-DR-022, design §3.8). A non-`known` input has `value: null` and is
 * never coerced to `false`, `0` or "no open issues" (INV-05).
 */
export const TypedDecisionInput = z
  .strictObject({
    name: zKey,
    type: z.string().min(1).max(64),
    value: zJsonValue({ maxBytes: 16 * 1024 }).nullable(),
    state: FactState,
    factIds: z.array(z.string().min(1).max(64)).max(256),
    sourceRefs: z.array(z.string().min(1).max(256)).max(64),
    provenanceClass: ProvenanceClass,
    verificationStatus: VerificationStatus,
    queryMethods: z.array(QueryMethod).max(QueryMethod.options.length),
    checkedAt: zInstant.optional(),
    exclusionReason: DecisionInputExclusionReason.optional(),
  })
  .refine((input) => input.state === 'known' || input.value === null, {
    error: 'A non-known input carries value null (INV-05)',
    path: ['value'],
  });
export type TypedDecisionInput = z.output<typeof TypedDecisionInput>;

/** One rule's result in a decision record (S10-DR-020). */
export const DecisionRuleResult = z.strictObject({
  ruleId: zKey,
  result: RuleResult,
  unknownInputs: z.array(zKey).max(64),
});
export type DecisionRuleResult = z.output<typeof DecisionRuleResult>;

/** An obligation a decision activates, with its supporting facts (S10-DR-028). */
export const ActivatedObligation = z.strictObject({
  key: zKey,
  ruleId: zKey.nullable(),
  supportingFacts: SupportingFacts,
  governingSource: GoverningSource,
  lifecycle: ObligationLifecycle,
});
export type ActivatedObligation = z.output<typeof ActivatedObligation>;

/** The principal a decision or checkpoint ran as (IAM-007). */
export const EvaluationPrincipal = z.strictObject({
  type: z.enum(PRINCIPAL_TYPES),
  accountId: zAccountId.optional(),
  accessContext: AccessContext,
  policyVersionId: zId('apv').nullable(),
});
export type EvaluationPrincipal = z.output<typeof EvaluationPrincipal>;

/**
 * An immutable `decision_evaluations` row (CDR-009, design §3.4). Module-internal: S05 reads it
 * through `DecisionRecordReader` and filters it by permission (S10-DR-103).
 */
export const DecisionEvaluationRecord = z.strictObject({
  decisionId: zId('dec'),
  runId: zId('run'),
  evaluationKind: DecisionEvaluationKind,
  checkpointId: zId('chk').nullable(),
  checkpointAttemptKey: z.string().min(1).max(200),
  nodeId: zNodeId.nullable(),
  executionRevision: z.number().int().min(0),
  decisionRevision: z.number().int().min(0),
  obligationRevision: z.number().int().min(0),
  supersedesDecisionId: zId('dec').nullable(),
  procedureVersionId: zId('pv'),
  artifactHash: zRuntimeHash,
  rulesHash: zRuntimeHash,
  ruleSetProvenance: z.strictObject({
    provenance: z.string().min(1).max(512),
    ruleVersions: z.record(zKey, z.string().min(1).max(64)),
  }),
  contextContractRef: z.string().min(1).max(200).nullable(),
  snapshotId: zId('css').nullable(),
  snapshotHash: zRuntimeHash.nullable(),
  inputs: z.array(TypedDecisionInput).max(256),
  materialInputsHash: zRuntimeHash,
  evaluationTime: zInstant,
  principal: EvaluationPrincipal,
  ruleResults: z.array(DecisionRuleResult).max(256),
  matchedRuleIds: z.array(zKey).max(256),
  route: zRouteValue,
  reasonCodes: z.array(z.string().min(1).max(64)).max(64),
  permittedDispositions: z
    .array(QualificationDisposition)
    .max(QualificationDisposition.options.length),
  activatedObligations: z.array(ActivatedObligation).max(256),
  runtimeCoreVersion: z.string().min(1).max(64),
  evaluationHash: zRuntimeHash,
  dataOrigin: RuntimeDataOrigin,
  createdAt: zInstant,
});
export type DecisionEvaluationRecord = z.output<typeof DecisionEvaluationRecord>;

/** One source a checkpoint looked at (S10-DR-061). */
export const CheckpointSource = z.strictObject({
  sourceKey: zKey,
  adapterKey: zKey,
  adapterVersion: z.string().min(1).max(64),
  sourceVersion: z.string().min(1).max(128).optional(),
  checkedAt: zInstant,
  coverage: CoverageState,
  queryMethod: QueryMethod,
  accessContext: AccessContext,
  verificationStatus: VerificationStatus,
});
export type CheckpointSource = z.output<typeof CheckpointSource>;

/** An immutable `execution_checkpoints` row (S10-DR-061, CDR-021). */
export const ExecutionCheckpointRecord = z.strictObject({
  checkpointId: zId('chk'),
  runId: zId('run'),
  kind: RuntimeCheckpointKind,
  stepId: zId('stp').nullable(),
  controlledAction: z.string().min(1).max(64).nullable(),
  causationId: z.string().min(1).max(128),
  snapshotId: zId('css').nullable(),
  snapshotHash: zRuntimeHash.nullable(),
  contractRef: z.string().min(1).max(200).nullable(),
  sources: z.array(CheckpointSource).max(64),
  checkedAt: zInstant,
  freshnessToleranceSeconds: z.number().int().min(0).nullable(),
  oldestSourceCheckedAt: zInstant.nullable(),
  freshnessOk: z.boolean(),
  coverageOk: z.boolean(),
  blockCodes: z.array(BlockReasonCode).max(BlockReasonCode.options.length),
  outcome: CheckpointOutcome,
  priorDecisionId: zId('dec').nullable(),
  resultingDecisionId: zId('dec').nullable(),
  resultingDecisionRevision: z.number().int().min(0).nullable(),
  resultingObligationRevision: z.number().int().min(0).nullable(),
  holdsEvaluated: z
    .array(
      z.strictObject({
        holdId: zId('hld'),
        revision: z.number().int().min(1),
        actionKinds: z.array(z.string().min(1).max(64)).max(8),
      }),
    )
    .max(100),
  principal: EvaluationPrincipal,
  consistency: z.strictObject({
    externalLock: z.literal('NONE'),
    adapterLimits: z.array(z.string().min(1).max(256)).max(32),
  }),
  dataOrigin: RuntimeDataOrigin,
});
export type ExecutionCheckpointRecord = z.output<typeof ExecutionCheckpointRecord>;

/** The pinned procedure version a run executes (S10-DR-003). */
export const ExecutionProcedureRef = z.strictObject({
  id: zId('prc'),
  key: zProcedureKey,
  versionId: zId('pv'),
  versionLabel: zVersionLabel,
  artifactHash: zRuntimeHash,
});
export type ExecutionProcedureRef = z.output<typeof ExecutionProcedureRef>;

/** The four monotonic revision counters of a run (S10-DR-026). */
export const ExecutionRevisions = z.strictObject({
  execution: z.number().int().min(1),
  context: z.number().int().min(0),
  decision: z.number().int().min(0),
  obligation: z.number().int().min(0),
});
export type ExecutionRevisions = z.output<typeof ExecutionRevisions>;

const zScope = z.strictObject({ scopeVersionId: zId('qsc'), scopeHash: zRuntimeHash });

/** What a step completion rested on (design §3.3 `completion_basis`). */
export const StepCompletionBasis = z.strictObject({
  decisionId: zId('dec').nullable(),
  decisionRevision: z.number().int().min(0),
  obligationRevision: z.number().int().min(0),
  checkpointId: zId('chk').optional(),
  approvalRecordIds: z.array(zId('apr')).max(50).optional(),
  evidenceAssessmentIds: z.array(zId('eva')).max(100).optional(),
  qualificationRecordId: zId('qlr').optional(),
});
export type StepCompletionBasis = z.output<typeof StepCompletionBasis>;

/** A step's dead-path reason (S10-DR-013). */
export const StepSkipReason = z.strictObject({
  kind: StepSkipReasonKind,
  decisionId: zId('dec').optional(),
  edgeId: z.string().min(1).max(128).optional(),
  route: zRouteValue.optional(),
});
export type StepSkipReason = z.output<typeof StepSkipReason>;

/** `getStepDetail` (design §4.2): block reasons, completion basis and the attempt chain. */
export const StepView = z.strictObject({
  stepId: zId('stp'),
  runId: zId('run'),
  nodeId: zNodeId,
  nodeType: NodeType,
  tokenKey: z.string().min(1).max(256),
  attempt: z.number().int().min(1),
  iteration: z.number().int().min(0),
  state: StepState,
  revision: z.number().int().min(1),
  outcome: zRouteValue.optional(),
  blockReasons: z.array(BlockReason).max(32),
  activationKind: StepActivationKind,
  activatedByDecisionId: zId('dec').optional(),
  assignmentRef: zId('asg').optional(),
  dueAt: zInstant.optional(),
  readyAt: zInstant.optional(),
  startedAt: zInstant.optional(),
  completedAt: zInstant.optional(),
  completedBy: ExecutionPrincipalRef.optional(),
  completionBasis: StepCompletionBasis.optional(),
  skipReason: StepSkipReason.optional(),
  waiverId: zId('wvr').optional(),
  supersededByStepId: zId('stp').optional(),
  /** Earlier attempts of the same node and token, oldest first. */
  priorAttemptStepIds: z.array(zId('stp')).max(100),
  exceptionPath: z.boolean(),
});
export type StepView = z.output<typeof StepView>;

/** `getExecutionObligations` item (design §4.2). */
export const ObligationView = z.strictObject({
  obligationId: zId('obl'),
  runId: zId('run'),
  key: zKey,
  instanceSeq: z.number().int().min(1),
  lifecycle: ObligationLifecycle,
  applicability: ObligationApplicability,
  status: ObligationStatus,
  activationState: ObligationActivationState,
  activatedByDecisionId: zId('dec'),
  activatedAt: zInstant,
  activatedObligationRevision: z.number().int().min(0),
  activatingRuleId: zKey.optional(),
  evidenceContractRef: z.string().min(1).max(200).optional(),
  approvalRoleKey: zKey.optional(),
  nodeId: zNodeId.optional(),
  waivable: z.boolean(),
  reusePolicy: ObligationReusePolicy,
  currentDecisionId: zId('dec'),
  satisfiedAt: zInstant.optional(),
  reviewRequired: z
    .strictObject({ at: zInstant, decisionId: zId('dec'), reason: ObligationReviewReason })
    .optional(),
  retiredAt: zInstant.optional(),
  waiverId: zId('wvr').optional(),
  trackedOnQualification: z.boolean(),
  statusChangedAt: zInstant,
});
export type ObligationView = z.output<typeof ObligationView>;

/** Obligation counts by status (design §4.2 `ExecutionView.obligations`). */
export const ObligationCounts = z.strictObject({
  active: z.number().int().min(0),
  requiresReview: z.number().int().min(0),
  satisfied: z.number().int().min(0),
  waived: z.number().int().min(0),
  retired: z.number().int().min(0),
  transferred: z.number().int().min(0),
  breached: z.number().int().min(0),
});
export type ObligationCounts = z.output<typeof ObligationCounts>;

const zScopeValue = z.string().min(1).max(128);

/**
 * The scope a run covers as its context snapshot records it (supplier, site, plant, component and
 * revision), for the issue panel's scope chip. A dimension the snapshot does not carry is absent,
 * never a wildcard.
 */
export const ExecutionScopeDimensions = z.strictObject({
  supplierId: zScopeValue.optional(),
  supplierSiteId: zScopeValue.optional(),
  receivingPlantId: zScopeValue.optional(),
  componentId: zScopeValue.optional(),
  componentRevision: zScopeValue.optional(),
});
export type ExecutionScopeDimensions = z.output<typeof ExecutionScopeDimensions>;

/** `getExecution` (S10-DR-101, design §4.2). */
export const ExecutionView = z.strictObject({
  runId: zId('run'),
  procedure: ExecutionProcedureRef,
  state: ExecutionState,
  blockReasons: z.array(BlockReason).max(32),
  dataOrigin: RuntimeDataOrigin,
  namespace: z.string().min(1).max(64).optional(),
  revisions: ExecutionRevisions,
  scope: zScope.optional(),
  authorityMode: DecisionAuthorityMode.optional(),
  currentDecision: z
    .strictObject({
      decisionId: zId('dec'),
      route: zRouteValue,
      matchedRuleIds: z.array(zKey).max(256),
      permittedDispositions: z
        .array(QualificationDisposition)
        .max(QualificationDisposition.options.length),
      evaluatedAt: zInstant,
    })
    .optional(),
  lastCheckpoint: z
    .strictObject({
      checkpointId: zId('chk'),
      kind: RuntimeCheckpointKind,
      checkedAt: zInstant,
      freshnessOk: z.boolean(),
      coverageOk: z.boolean(),
      toleranceSeconds: z.number().int().min(0).optional(),
    })
    .optional(),
  obligations: ObligationCounts,
  activeSteps: z
    .array(
      StepView.pick({
        stepId: true,
        nodeId: true,
        nodeType: true,
        state: true,
        dueAt: true,
        blockReasons: true,
      }),
    )
    .max(500),
  nextActions: z
    .array(
      z.strictObject({
        kind: z.string().min(1).max(64),
        stepId: zId('stp').optional(),
        allowed: z.boolean(),
      }),
    )
    .max(100),
  finalDecisionAck: z
    .strictObject({
      qualificationRecordId: zId('qlr'),
      status: z.union([ExternalApplicationStatus, z.literal('INTERNAL_RECORDED')]),
      at: zInstant,
    })
    .optional(),
  linkedIssueRef: z.strictObject({ issueId: z.string().min(1).max(64) }).optional(),
  startedAt: zInstant.optional(),
  completedAt: zInstant.optional(),
  terminal: z.strictObject({ outcome: ExecutionTerminalOutcome, at: zInstant }).optional(),
  scopeDimensions: ExecutionScopeDimensions.optional(),
});
export type ExecutionView = z.output<typeof ExecutionView>;

/** `listExecutions` item; keyset order `(updatedAt DESC, runId)` (design §4.2). */
export const ExecutionSummary = z.strictObject({
  runId: zId('run'),
  procedure: ExecutionProcedureRef.pick({
    id: true,
    key: true,
    versionId: true,
    versionLabel: true,
  }),
  state: ExecutionState,
  blockReasonCodes: z.array(BlockReasonCode).max(BlockReasonCode.options.length),
  dataOrigin: RuntimeDataOrigin,
  namespace: z.string().min(1).max(64).optional(),
  scopeVersionId: zId('qsc').optional(),
  route: zRouteValue.optional(),
  /** The issue the run was started from, so runs of one procedure can be told apart. */
  linkedIssueRef: z.strictObject({ issueId: z.string().min(1).max(64) }).optional(),
  startedAt: zInstant.optional(),
  updatedAt: zInstant,
  completedAt: zInstant.optional(),
});
export type ExecutionSummary = z.output<typeof ExecutionSummary>;
