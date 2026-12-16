/**
 * Runtime ports (S10 design §4.5–4.6, S00 §19.4). Pure types only.
 *
 * Consumed (S10 defines, others implement; called inside S10's transaction, so implementations do
 * no network I/O there — the contract suites check it): `HoldQuery` (S14, IF-30), `EvidenceGate`
 * (S12, IF-32), `QualificationGateway` (S13, IF-35), `HumanTaskGateway` (S11, IF-31) and
 * `ActionDispatchPort` (S15, IF-52).
 *
 * Provided (S10 implements in `modules/runtime`): `RuntimeControlService` (IF-28/29, for S11 and
 * S13), `DecisionRecordReader` (for S05 IF-18) and `ObligationConditionPort` (for S13).
 * `ExecutionMigrationPort` (S14) is not published yet (PRG-DEC-02).
 */
import type { TrustedContext } from '../context.js';
import type {
  ApprovalOutcome,
  BlockReasonCode,
  ControlledActionKind,
  DataOrigin,
  DecisionAuthorityMode,
  EvidenceAcceptance,
  EvidenceVerificationMethod,
  ExecutionState,
  ExternalApplicationStatus,
  IntegrationJobStatus,
  ObligationLifecycle,
  ObligationStatus,
  QualificationDisposition,
  StepState,
} from '../enums.js';
import type { AuthzDecision } from '../iam/decision.js';
import type { PrefixedId } from '../ids.js';
import type { Tx } from '../ports.js';
import type { Instant } from '../time.js';
import type { CheckpointResult, StepTransitionResult } from './commands.js';
import type {
  HoldMatchBasis,
  HoldOrigin,
  HoldReasonCode,
  HoldScopeDimension,
  HoldTargetKind,
  RuntimeCheckpointKind,
  StepActivationKind,
  StepClosureReason,
} from './enums.js';
import type {
  BlockReason,
  DecisionEvaluationRecord,
  ExecutionCheckpointRecord,
  ExecutionPrincipalRef,
} from './views.js';

/**
 * A runtime value as the S06 evaluator represents it (S06 design §4.4.6): decimals, datetimes and
 * durations as canonical strings, never binary floats (D-23).
 */
export type RuntimeTypedValue =
  | { readonly t: 'null' }
  | { readonly t: 'boolean'; readonly v: boolean }
  | { readonly t: 'string' | 'enum' | 'decimal' | 'datetime' | 'duration'; readonly v: string }
  | { readonly t: 'integer'; readonly v: number }
  | { readonly t: 'array'; readonly v: readonly RuntimeTypedValue[] }
  | { readonly t: 'object'; readonly v: Readonly<Record<string, RuntimeTypedValue>> };

/** IR label reference; text lives in the artifact's `labels` (S06 design §4.6). */
export type RuntimeLabelRef = { readonly key: string };

// ---------------------------------------------------------------------------------------------
// HoldQuery (S14 implements; IF-30). Shapes ratified in S00 §19.3 (S14 design §4).
// ---------------------------------------------------------------------------------------------

/** Everything S10 knows about the target; S14 matches holds whose target is a subset of it. */
export type HoldTargetRef = {
  readonly runId?: PrefixedId<'run'>;
  readonly nodeId?: string;
  readonly obligationKey?: string;
  readonly procedureId: PrefixedId<'prc'>;
  readonly procedureVersionId: PrefixedId<'pv'>;
  /** An unresolved scope fails closed (`SCOPE_UNRESOLVED_FAIL_CLOSED`). */
  readonly scope?: {
    readonly scopeVersionId?: string;
    readonly scopeHash?: string;
    readonly dimensions: Readonly<Partial<Record<HoldScopeDimension, string>>>;
    readonly resolved: boolean;
  };
  readonly qualificationRecordId?: string;
};

export type OperationalHoldView = {
  readonly holdId: PrefixedId<'hld'>;
  readonly revision: number;
  readonly targetKind: HoldTargetKind;
  readonly actionKinds: readonly ControlledActionKind[];
  readonly reasonCode: HoldReasonCode;
  readonly reasonMessageKey: string;
  /** `false`: no pinned version or disposition overrides it. */
  readonly waivable: boolean;
  /** Evidence collection may complete under this hold (S10-DR-068). */
  readonly allowsEvidenceCollection: boolean;
  readonly effectiveFrom: Instant;
  readonly effectiveUntil: Instant | null;
  readonly origin: HoldOrigin;
  readonly changeReviewId: string | null;
  readonly releaseRoleMappingKey: string | null;
  readonly matchBasis: HoldMatchBasis;
};

/** Live hold enforcement at controlled boundaries (S10-DR-005, S10-DR-068). */
export interface HoldQuery {
  /** Holds active at `at` for `action` on `target`; `ALL_CONTROLLED` holds match every action. */
  activeHolds(
    tx: Tx,
    target: HoldTargetRef,
    action: ControlledActionKind,
    at: Instant,
  ): Promise<readonly OperationalHoldView[]>;
}

// ---------------------------------------------------------------------------------------------
// EvidenceGate (S12 implements; IF-32)
// ---------------------------------------------------------------------------------------------

/** What S12 needs to judge one obligation instance. */
export type ExecutionObligationView = {
  readonly obligationId: PrefixedId<'obl'>;
  readonly runId: PrefixedId<'run'>;
  readonly obligationKey: string;
  readonly instanceSeq: number;
  readonly lifecycle: ObligationLifecycle;
  readonly status: ObligationStatus;
  readonly evidenceContractRef?: string;
  readonly approvalRoleKey?: string;
  readonly nodeId?: string;
  readonly stepIds: readonly PrefixedId<'stp'>[];
  readonly decisionId: PrefixedId<'dec'>;
  readonly decisionRevision: number;
  readonly obligationRevision: number;
  readonly supportingFactsHash: string;
  readonly procedureVersionId: PrefixedId<'pv'>;
  readonly scope?: { readonly scopeVersionId: string; readonly scopeHash: string };
  readonly dataOrigin: DataOrigin;
};

export type EvidenceGateResult = {
  readonly obligationId: PrefixedId<'obl'>;
  readonly outcome: 'SATISFIED' | 'NOT_SATISFIED' | 'NOT_REQUIRED';
  readonly blockReason?:
    'EVIDENCE_MISSING' | 'EVIDENCE_NOT_ACCEPTED' | 'OBLIGATION_REQUIRES_REVIEW';
  readonly errorCode?: 'EVIDENCE_NOT_ACCEPTED' | 'EVIDENCE_NOT_APPLICABLE' | 'EVIDENCE_INVALID';
  readonly accepted: readonly {
    readonly evidenceRecordId: string;
    readonly evidenceVersion: number;
    readonly assessmentId: string;
    readonly verificationMethod: EvidenceVerificationMethod;
    readonly acceptedAt: Instant;
    readonly decisionId: PrefixedId<'dec'>;
    readonly obligationRevision: number;
  }[];
  readonly pending: readonly {
    readonly evidenceRecordId: string;
    readonly assessmentId?: string;
    readonly acceptance: EvidenceAcceptance;
  }[];
  readonly contractVersion?: string;
  readonly evaluatedAt: Instant;
  readonly reasons: readonly { readonly code: string; readonly messageKey: string }[];
};

/** Evidence acceptance for a completing step's obligations (S10-DR-050, EVD-004). */
export interface EvidenceGate {
  evaluate(tx: Tx, obligation: ExecutionObligationView, at: Instant): Promise<EvidenceGateResult>;
}

// ---------------------------------------------------------------------------------------------
// QualificationGateway (S13 implements; IF-35)
// ---------------------------------------------------------------------------------------------

export type DispositionRequest = {
  readonly runId: PrefixedId<'run'>;
  readonly stepId: PrefixedId<'stp'>;
  readonly qualificationRecordId: string;
  readonly decisionId: PrefixedId<'dec'>;
  readonly decisionRevision: number;
  readonly obligationRevision: number;
  readonly executionRevision: number;
  readonly scopeVersionId: string;
  readonly scopeHash: string;
  readonly route: string;
  readonly permittedDispositions: readonly QualificationDisposition[];
  readonly requestedDisposition: QualificationDisposition;
  /** Every one is satisfied or disposed at clearance. */
  readonly executionGateObligationIds: readonly PrefixedId<'obl'>[];
  readonly holdsChecked: { readonly at: Instant; readonly activeHoldIds: readonly [] };
  readonly principal: ExecutionPrincipalRef;
  readonly at: Instant;
};

export type ConditionHandoff = {
  readonly obligationKey: string;
  readonly linkedCaseRef: string;
  readonly ownerRef: string;
  readonly dueAt: Instant;
  readonly breachPolicyRef: string;
};

export type DispositionCheck = {
  readonly allowed: boolean;
  readonly code?:
    | 'DISPOSITION_NOT_PERMITTED'
    | 'SCOPE_AMBIGUOUS'
    | 'CONFLICT_STALE_REVISION'
    | 'ADAPTER_CAPABILITY_INSUFFICIENT';
  readonly reasons: readonly { readonly code: string; readonly messageKey: string }[];
  readonly qualificationRecordId?: string;
  readonly disposition?: QualificationDisposition;
  readonly authorityMode: DecisionAuthorityMode;
  readonly externalApplication: {
    readonly required: boolean;
    readonly status: ExternalApplicationStatus;
  };
  readonly validFrom?: Instant;
  readonly validUntil?: Instant;
  readonly restrictionCount: number;
  readonly conditionHandoffs: readonly ConditionHandoff[];
};

/** S13 validates a qualification disposition before S10 completes the decision step. */
export interface QualificationGateway {
  validateDispositionRequest(tx: Tx, req: DispositionRequest): Promise<DispositionCheck>;
}

// ---------------------------------------------------------------------------------------------
// HumanTaskGateway (S11 implements; IF-31)
// ---------------------------------------------------------------------------------------------

export type HumanStepNodeType = 'human_task' | 'approval' | 'evidence_collection';

/** A human step as S11 sees it: everything it needs to assign, check and record. */
export type HumanStepView = {
  readonly tenantId: PrefixedId<'tnt'>;
  readonly runId: PrefixedId<'run'>;
  readonly stepId: PrefixedId<'stp'>;
  readonly stepRevision: number;
  readonly nodeId: string;
  readonly nodeType: HumanStepNodeType;
  readonly attempt: number;
  readonly iteration: number;
  readonly state: StepState;
  readonly activationKind: StepActivationKind;
  readonly priorAttemptStepId?: PrefixedId<'stp'>;
  readonly procedure: {
    readonly procedureId: PrefixedId<'prc'>;
    readonly procedureKey: string;
    readonly versionId: PrefixedId<'pv'>;
    readonly versionLabel: string;
    readonly displayName: string;
  };
  readonly run: {
    readonly state: ExecutionState;
    readonly initiatedBy: ExecutionPrincipalRef;
    readonly requesterAccountId?: string;
    readonly dataOrigin: DataOrigin;
    readonly namespace?: string;
    readonly scopeLabel?: string;
    readonly executionRevision: number;
    readonly decisionRevision: number;
    readonly obligationRevision: number;
    readonly currentDecisionId?: PrefixedId<'dec'>;
  };
  readonly node: {
    readonly title: RuntimeLabelRef;
    readonly instructions?: RuntimeLabelRef;
    /** IR assignment policy, passed through as data. */
    readonly assignment: unknown;
    readonly dueIn?: string;
    readonly form?: {
      readonly formKey: string;
      readonly formVersion: string;
      readonly definitionHash: string;
    };
    /** IR approval policy, passed through as data. */
    readonly approval?: unknown;
    readonly completion: unknown;
    readonly outputs: readonly { readonly field: string; readonly variable: string }[];
    readonly controlledAction?: ControlledActionKind;
  };
  readonly obligations: readonly {
    readonly obligationId: PrefixedId<'obl'>;
    readonly key: string;
    readonly status: ObligationStatus;
    readonly lifecycle: ObligationLifecycle;
    readonly evidenceContractRef?: string;
    readonly approvalRoleKey?: string;
    readonly compatibleSinceDecisionRevision: number;
  }[];
  /** Who performed earlier steps, for separation of duties. */
  readonly performerFacts: readonly {
    readonly nodeId: string;
    readonly stepId: PrefixedId<'stp'>;
    readonly accountId: string;
    readonly obligationKeys: readonly string[];
  }[];
  readonly visibleVariables: Readonly<Record<string, RuntimeTypedValue>>;
};

export type HumanActivationResult = {
  readonly status: 'ASSIGNED' | 'POOL_OPEN' | 'APPROVAL_OPEN' | 'NO_ELIGIBLE_ASSIGNEE';
  readonly assignmentIds: readonly string[];
  readonly dueAt?: Instant;
  readonly slotCount?: number;
};

export type ActorCheck = {
  readonly allowed: boolean;
  readonly code?: 'FORBIDDEN' | 'SOD_VIOLATION' | 'DELEGATION_INVALID' | 'STEP_NOT_ACTIONABLE';
  readonly assignmentId?: string;
  readonly claimed?: boolean;
  readonly viaDelegationId?: string;
  readonly policyVersionId: string;
};

export type StepInputSubmission = {
  readonly values: Readonly<Record<string, unknown>>;
  readonly formDefinitionHash?: string;
  /** AI-assisted provenance, passed through from `completeStep` (P12). */
  readonly prefill?: {
    readonly source: 'AGENT_DRAFT';
    readonly agentDraftId: string;
    readonly fieldKeys: readonly string[];
  };
};

export type StepInputResult =
  | {
      readonly ok: true;
      readonly stepInputId: string;
      readonly payloadHash: string;
      readonly outputs: Readonly<Record<string, RuntimeTypedValue>>;
    }
  | {
      readonly ok: false;
      readonly fieldErrors: readonly {
        readonly path: string;
        readonly code: string;
        readonly message: string;
      }[];
    };

export type StepClosure = { readonly reason: StepClosureReason; readonly at: Instant };

/** Synchronous human-work hooks in S10's transaction (design §12 P1). */
export interface HumanTaskGateway {
  onStepActivated(tx: Tx, step: HumanStepView): Promise<HumanActivationResult>;
  checkActor(
    tx: Tx,
    ctx: TrustedContext,
    step: HumanStepView,
    action: 'START' | 'COMPLETE',
  ): Promise<ActorCheck>;
  recordStepInputs(
    tx: Tx,
    ctx: TrustedContext,
    step: HumanStepView,
    sub: StepInputSubmission,
  ): Promise<StepInputResult>;
  onStepClosed(tx: Tx, step: HumanStepView, closure: StepClosure): Promise<void>;
}

// ---------------------------------------------------------------------------------------------
// ActionDispatchPort (S15 implements; IF-52). Service actions are deferred (PRG-DEC-02); the type
// is published so S15 can plan against it.
// ---------------------------------------------------------------------------------------------

export type RuntimeActionIntent = {
  readonly idempotencyKey: string;
  readonly runId: PrefixedId<'run'>;
  readonly stepId: PrefixedId<'stp'>;
  readonly attempt: number;
  readonly actionRef: string;
  readonly inputs: Readonly<Record<string, RuntimeTypedValue>>;
  readonly principalPolicy: 'USER_AUTHORIZED_APP' | 'APP_CONFIGURED';
  readonly authorizingPrincipal?: ExecutionPrincipalRef;
  readonly dataOrigin: DataOrigin;
  readonly sandbox: false;
};

export interface ActionDispatchPort {
  recordIntent(
    tx: Tx,
    intent: RuntimeActionIntent,
  ): Promise<{ integrationJobId: string; status: IntegrationJobStatus; deduplicated: boolean }>;
  requestReconcile(
    tx: Tx,
    integrationJobId: string,
    reason: 'TIMEOUT' | 'MANUAL' | 'RECOVERY',
  ): Promise<void>;
  getStatus(
    tx: Tx,
    integrationJobId: string,
  ): Promise<{ status: IntegrationJobStatus; receiptRef?: string; errorCode?: string }>;
}

// ---------------------------------------------------------------------------------------------
// Provided: RuntimeControlService (IF-28/IF-29)
// ---------------------------------------------------------------------------------------------

export type ControlledActionRequest = {
  readonly runId: PrefixedId<'run'>;
  readonly stepId?: PrefixedId<'stp'>;
  readonly action: ControlledActionKind;
  readonly expected: {
    readonly stepRevision?: number;
    readonly executionRevision?: number;
    readonly decisionRevision: number;
    readonly obligationRevision: number;
    readonly scopeVersionId?: string;
  };
};

/** Proof that a controlled action passed every runtime check in this transaction. */
export type ControlledActionClearance = {
  readonly clearanceId: string;
  readonly runId: PrefixedId<'run'>;
  readonly stepId?: PrefixedId<'stp'>;
  readonly action: ControlledActionKind;
  readonly executionRevision: number;
  readonly stepRevision?: number;
  readonly decisionId: PrefixedId<'dec'>;
  readonly decisionRevision: number;
  readonly obligationRevision: number;
  readonly checkpointId: PrefixedId<'chk'>;
  readonly checkedAt: Instant;
  readonly toleranceSeconds?: number;
  readonly route: string;
  readonly permittedDispositions: readonly QualificationDisposition[];
  readonly obligations: readonly {
    readonly obligationId: PrefixedId<'obl'>;
    readonly key: string;
    readonly status: ObligationStatus;
    readonly lifecycle: ObligationLifecycle;
    readonly compatibleSinceDecisionRevision: number;
  }[];
  readonly scope?: { readonly scopeVersionId: string; readonly scopeHash: string };
  readonly authorityMode?: DecisionAuthorityMode;
  readonly evaluatedAt: Instant;
};

export type ControlledStepOutcome =
  | {
      readonly kind: 'QUALIFICATION_DECISION';
      readonly qualificationRecordId: string;
      readonly disposition: QualificationDisposition;
      /**
       * The scope version the record rests on, as S13 derived it from the run's context snapshot.
       * A run that pins a scope must name the same one; a run that pins none decides on this one.
       */
      readonly scope?: { readonly scopeVersionId: string; readonly scopeHash: string };
    }
  | {
      readonly kind: 'EXTERNAL_APPLICATION';
      readonly applicationId: string;
      readonly status: ExternalApplicationStatus;
    };

/**
 * The runtime operations S11 and S13 call (design §4.6). Methods taking `tx` run in the caller's
 * transaction; `runCheckpoint` opens its own because it resolves context first (ADR-013).
 * Failures throw a domain error carrying an S00 error code.
 */
export interface RuntimeControlService {
  getStepView(tx: Tx, ctx: TrustedContext, stepId: PrefixedId<'stp'>): Promise<HumanStepView>;
  runCheckpoint(
    ctx: TrustedContext,
    req: {
      readonly runId: PrefixedId<'run'>;
      readonly kind: RuntimeCheckpointKind;
      readonly stepId?: PrefixedId<'stp'>;
      readonly causationId: string;
    },
  ): Promise<CheckpointResult>;
  assertControlledAction(
    tx: Tx,
    ctx: TrustedContext,
    req: ControlledActionRequest,
  ): Promise<ControlledActionClearance>;
  applyApprovalOutcome(
    tx: Tx,
    ctx: TrustedContext,
    req: {
      readonly clearance: ControlledActionClearance;
      readonly stepId: PrefixedId<'stp'>;
      readonly outcome: ApprovalOutcome;
      readonly approvalRecordIds: readonly string[];
    },
  ): Promise<StepTransitionResult>;
  completeControlledStep(
    tx: Tx,
    ctx: TrustedContext,
    req: {
      readonly clearance: ControlledActionClearance;
      readonly stepId: PrefixedId<'stp'>;
      readonly outcome: ControlledStepOutcome;
    },
  ): Promise<StepTransitionResult>;
  /** S11: no eligible assignee after a mapping change. */
  markStepBlocked(tx: Tx, stepId: PrefixedId<'stp'>, reason: BlockReason): Promise<void>;
  /** S11: eligibility restored; the step returns to its `resumeState` (P12). */
  clearStepBlock(
    tx: Tx,
    stepId: PrefixedId<'stp'>,
    req: {
      readonly code: BlockReasonCode;
      readonly messageKey: string;
      readonly activation: HumanActivationResult;
    },
  ): Promise<void>;
}

/** One obligation of a run as its qualification decision sees it (SEQ-07). */
export type RunObligationStatus = {
  readonly obligationId: PrefixedId<'obl'>;
  readonly key: string;
  readonly lifecycle: ObligationLifecycle;
  readonly status: ObligationStatus;
  /** The node whose step satisfies it; absent for a run-level obligation. */
  readonly nodeId?: string;
  readonly evidenceContractRef?: string;
  readonly approvalRoleKey?: string;
};

/**
 * The applicable obligations of a run (those the current decision activates) and the open
 * prerequisite gates of its qualification decision step, by key order. `qualificationStep` is
 * absent when the procedure records no qualification decision.
 */
export type RunObligationsReport = {
  readonly runId: PrefixedId<'run'>;
  readonly decisionId?: PrefixedId<'dec'>;
  readonly decisionRevision: number;
  readonly obligationRevision: number;
  readonly obligations: readonly RunObligationStatus[];
  readonly qualificationStep?: {
    readonly stepId: PrefixedId<'stp'>;
    readonly nodeId: string;
    readonly state: StepState;
  };
  /** Empty when the qualification decision may proceed as far as obligations go. */
  readonly missingForQualification: readonly RunObligationStatus[];
};

/**
 * Obligation read port for S13 (SEQ-07): what `recordQualificationDecision` shows when it refuses
 * a decision with `OBLIGATION_UNSATISFIED`. Reads in the caller's tenant transaction; `null` for a
 * run the tenant does not have.
 */
export interface RuntimeObligationReader {
  getRunObligations(tx: Tx, runId: PrefixedId<'run'>): Promise<RunObligationsReport | null>;
}

/** Full decision and checkpoint records for S05's permission-filtered explanations (IF-18). */
export interface DecisionRecordReader {
  getDecision(tx: Tx, decisionId: PrefixedId<'dec'>): Promise<DecisionEvaluationRecord | null>;
  listDecisions(tx: Tx, runId: PrefixedId<'run'>): Promise<DecisionEvaluationRecord[]>;
  getCheckpoint(tx: Tx, checkpointId: PrefixedId<'chk'>): Promise<ExecutionCheckpointRecord | null>;
}

/** Post-completion qualification conditions (S10-DR-049); only S13 calls it. */
export interface ObligationConditionPort {
  recordConditionHandoff(
    tx: Tx,
    req: { readonly obligationId: PrefixedId<'obl'>; readonly handoff: ConditionHandoff },
  ): Promise<void>;
  recordConditionOutcome(
    tx: Tx,
    ctx: TrustedContext,
    req: {
      readonly obligationId: PrefixedId<'obl'>;
      readonly to: 'SATISFIED' | 'BREACHED' | 'WAIVED' | 'RETIRED';
      readonly reason: string;
      readonly authz: AuthzDecision;
      readonly sourceRef: string;
    },
  ): Promise<void>;
}
