import type {
  BlockReason,
  DataOrigin,
  ExecutionPrincipalRef,
  ExecutionState,
  ExecutionTerminalOutcome,
  ExecutionVariableSensitivity,
  ExecutionVariableSource,
  ExternalApplicationStatus,
  Instant,
  NodeType,
  ObligationActivationState,
  ObligationApplicability,
  ObligationLifecycle,
  ObligationReusePolicy,
  ObligationReviewReason,
  ObligationStatus,
  PrefixedId,
  RuntimeTypedValue,
  Sha256,
  StepActivationKind,
  StepCompletionBasis,
  StepSkipReason,
  StepState,
  SupportingFacts,
  GoverningSource,
} from '@procedureos/contracts';

/*
 * The run state the pure reducer reads and returns (S10 design §2.2, §3). Each entity mirrors a
 * row of the S10 tables, so the shell loads rows into an `ExecState` and the persist writer diffs
 * the reducer's output back into rows. Everything is readonly: the core returns new objects.
 */

export type RunId = PrefixedId<'run'>;
export type StepId = PrefixedId<'stp'>;
export type DecisionId = PrefixedId<'dec'>;
export type ObligationId = PrefixedId<'obl'>;
export type CheckpointId = PrefixedId<'chk'>;
export type SnapshotId = PrefixedId<'css'>;

/** `execution_runs.pause` (design §3.1). */
export type RunPause = {
  readonly reason: string;
  readonly by: ExecutionPrincipalRef;
  readonly at: Instant;
  readonly dispositionId?: PrefixedId<'cdp'>;
};

/** `execution_runs.terminal` (design §3.1). */
export type RunTerminal = {
  readonly outcome: ExecutionTerminalOutcome;
  readonly reason?: string;
  readonly by?: ExecutionPrincipalRef;
  readonly at: Instant;
  readonly endStepId?: StepId;
};

/** `execution_runs.final_decision_ack`. */
export type FinalDecisionAck = {
  readonly qualificationRecordId: PrefixedId<'qlr'>;
  readonly authorityMode: 'INTERNAL_RECORD' | 'EXTERNAL_SYSTEM';
  readonly status: ExternalApplicationStatus | 'INTERNAL_RECORDED';
  readonly at: Instant;
};

/** Monotonic run counters (S10-DR-026); `execution` is the row revision. */
export type RunRevisions = {
  readonly execution: number;
  readonly context: number;
  readonly decision: number;
  readonly obligation: number;
};

/** One `execution_runs` row, as the core sees it. */
export type ExecRun = {
  readonly runId: RunId;
  readonly procedureId: PrefixedId<'prc'>;
  readonly procedureKey: string;
  readonly procedureVersionId: PrefixedId<'pv'>;
  readonly versionLabel: string;
  readonly artifactHash: Sha256;
  readonly state: ExecutionState;
  readonly revisions: RunRevisions;
  readonly blockReasons: readonly BlockReason[];
  readonly pause: RunPause | null;
  readonly terminal: RunTerminal | null;
  readonly currentDecisionId: DecisionId | null;
  readonly currentSnapshotId: SnapshotId | null;
  /** `{ [decisionNodeId]: { route, decisionId } }` for route-drift detection. */
  readonly takenRoutes: Readonly<
    Record<string, { readonly route: string; readonly decisionId: DecisionId }>
  >;
  readonly finalDecisionAck: FinalDecisionAck | null;
  readonly needsAdvance: boolean;
  readonly dataOrigin: Extract<DataOrigin, 'LIVE' | 'SYNTHETIC'>;
  readonly startedAt: Instant | null;
  readonly completedAt: Instant | null;
};

/** One `step_executions` row (design §3.3). */
export type ExecStep = {
  readonly stepId: StepId;
  readonly nodeId: string;
  readonly nodeType: NodeType;
  readonly tokenKey: string;
  readonly attempt: number;
  readonly iteration: number;
  readonly state: StepState;
  readonly revision: number;
  readonly outcome: string | null;
  readonly blockReasons: readonly BlockReason[];
  readonly activationKind: StepActivationKind;
  readonly activatedByDecisionId: DecisionId | null;
  readonly assignmentRef: PrefixedId<'asg'> | null;
  readonly dueAt: Instant | null;
  readonly readyAt: Instant | null;
  readonly startedAt: Instant | null;
  readonly completedAt: Instant | null;
  readonly completedBy: ExecutionPrincipalRef | null;
  readonly completionBasis: StepCompletionBasis | null;
  readonly skipReason: StepSkipReason | null;
  readonly waiverId: PrefixedId<'wvr'> | null;
  readonly supersededByStepId: StepId | null;
  readonly exceptionPath: boolean;
};

/** `execution_obligations.satisfied` (design §3.5). */
export type ObligationSatisfaction = {
  readonly at: Instant;
  readonly decisionId: DecisionId;
  readonly obligationRevision: number;
  readonly supportingFactsHash: Sha256;
  readonly scopeVersionId: string | null;
  readonly by: {
    readonly stepId?: StepId;
    readonly approvalRecordIds?: readonly string[];
    readonly evidenceAssessmentIds?: readonly string[];
    readonly carryForwardFrom?: DecisionId;
  };
};

/** One `execution_obligations` row (design §3.5). Activation fields never change. */
export type ExecObligation = {
  readonly obligationId: ObligationId;
  readonly key: string;
  readonly instanceSeq: number;
  readonly lifecycle: ObligationLifecycle;
  readonly applicability: ObligationApplicability;
  readonly status: ObligationStatus;
  readonly activationState: ObligationActivationState;
  readonly activatedByDecisionId: DecisionId;
  readonly activatedAt: Instant;
  readonly activatedObligationRevision: number;
  readonly activatingRuleId: string | null;
  readonly activatingFacts: SupportingFacts;
  readonly governingSource: GoverningSource;
  readonly evidenceContractRef: string | null;
  readonly approvalRoleKey: string | null;
  readonly nodeId: string | null;
  readonly waivable: boolean;
  readonly reusePolicy: ObligationReusePolicy;
  readonly currentDecisionId: DecisionId;
  readonly satisfied: ObligationSatisfaction | null;
  readonly reviewRequired: {
    readonly at: Instant;
    readonly decisionId: DecisionId;
    readonly reason: ObligationReviewReason;
    readonly priorSatisfied: ObligationSatisfaction | null;
  } | null;
  readonly waiverId: PrefixedId<'wvr'> | null;
  readonly trackedOnQualification: boolean;
  readonly statusChangedAt: Instant;
};

/** The current version of one `execution_variables` key (design §3.2). */
export type ExecVariable = {
  readonly key: string;
  readonly version: number;
  readonly value: RuntimeTypedValue | null;
  readonly valueHash: Sha256;
  readonly sensitivity: ExecutionVariableSensitivity;
  readonly source: ExecutionVariableSource;
  readonly writtenByStepId: StepId | null;
  readonly decisionId: DecisionId | null;
};

/** Everything the reducer needs about one run. */
export type ExecState = {
  readonly run: ExecRun;
  readonly steps: readonly ExecStep[];
  readonly obligations: readonly ExecObligation[];
  readonly variables: Readonly<Record<string, ExecVariable>>;
};
