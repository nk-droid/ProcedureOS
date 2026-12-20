import type {
  AuthzFacts,
  DispositionContextState,
  ExecutionScopeDimension,
  Instant,
  ObligationConditionPort,
  PrefixedId,
  QualificationPolicyEngine,
  RuntimeControlService,
  ScopeResolutionStatus,
  TrustedContext,
  Tx,
} from '@procedureos/contracts';

/*
 * What `recordQualificationDecision` reads and calls (design §4.1, T13-018). Each port is owned by
 * another subsystem and runs in the command's transaction; none does network I/O. The runtime ports
 * are S10's own shapes; the readers below are S13's, so the providers can adapt to them without S13
 * changing (PRG-DEC-02: the scope comes from the execution's context snapshot until the full
 * resolver lands).
 */

/** S10 (IF-28/IF-29, S10-DR-049): clearance, step completion and condition hand-offs. */
export type QualificationRuntime = {
  readonly control: Pick<
    RuntimeControlService,
    'assertControlledAction' | 'completeControlledStep' | 'runCheckpoint'
  >;
  readonly conditions: Pick<ObligationConditionPort, 'recordConditionHandoff'>;
};

/**
 * S10: "are the decision's prerequisite obligations satisfied?", with the keys of the missing ones
 * (SEQ-07). Obligation statuses decide alone: a linked Jira issue's status counts for nothing.
 */
export type QualificationPrerequisiteReader = {
  prerequisites(
    tx: Tx,
    req: {
      readonly runId: string;
      readonly stepId: string;
      readonly decisionId: string;
      readonly decisionRevision: number;
      readonly obligationRevision: number;
    },
  ): Promise<{ readonly satisfied: boolean; readonly missingObligationKeys: readonly string[] }>;
};

/** The facts of one runtime decision S13 records with the qualification (S10 IF-18). */
export type QualificationDecisionFacts = {
  readonly decisionId: string;
  readonly decisionRevision: number;
  readonly obligationRevision: number;
  readonly procedureVersionId: string;
  readonly snapshotId: PrefixedId<'css'> | null;
  readonly matchedRuleIds: readonly string[];
  readonly evaluationTime: Instant;
  readonly dataOrigin: 'LIVE' | 'SYNTHETIC';
};

/** S10 decision records (IF-18), as S13 reads them. */
export type QualificationDecisionSource = {
  /** The procedure version the run executes; `null` for an unknown run. */
  pinnedVersion(tx: Tx, runId: string): Promise<string | null>;
  decision(tx: Tx, decisionId: string): Promise<QualificationDecisionFacts | null>;
};

/** The qualification scope of an execution, from its context snapshot (S05; PRG-DEC-02). */
export type ExecutionQualificationScope = {
  /**
   * The `qsc_` version the run pins; `null` when it pins none, and S13 derives the version from
   * the snapshot's identity and hash when it records the decision.
   */
  readonly scopeVersionId: string | null;
  readonly scopeHash: string;
  readonly dimensions: readonly ExecutionScopeDimension[];
  /** As the snapshot resolved the dimensions; an incomplete identity is `UNRESOLVED` regardless. */
  readonly resolution: ScopeResolutionStatus;
  readonly contextState: DispositionContextState;
  /** Open finding keys the snapshot holds for the scope (S13-DR-049). */
  readonly findingKeys: readonly string[];
};

export type QualificationScopeSource = {
  scopeOf(
    tx: Tx,
    req: { readonly runId: string; readonly snapshotId: string | null },
  ): Promise<ExecutionQualificationScope | null>;
};

/** The canonical IR of a pinned procedure version (IF-25); `null` when it is not stored. */
export type ProcedureIrReader = {
  canonicalIr(tx: Tx, procedureVersionId: string): Promise<unknown>;
};

/** One recorded approval of the run (S11). */
export type RecordedApproval = {
  readonly approvalId: string;
  readonly roleKey: string;
  readonly approverAccountId: string;
  readonly decidedAt: Instant;
};

/** S11: the run's recorded `APPROVE` decisions, an input fact. */
export type QualificationApprovalSource = {
  approvalsOf(tx: Tx, runId: string): Promise<readonly RecordedApproval[]>;
};

/** S12: the evidence bundle the decision rests on, an input fact. */
export type QualificationEvidenceSource = {
  bundleOf(
    tx: Tx,
    req: { readonly runId: string; readonly decisionId: string },
  ): Promise<{
    readonly bundleHash: string;
    readonly assessmentIds: readonly string[];
    /** Earliest expiry of the evidence bounding the decision; `null` when none expires. */
    readonly earliestExpiry: Instant | null;
  } | null>;
};

/** S03 (IF-09): whether an account holds a role mapping at a time. */
export type QualificationRoleLookup = {
  hasRoleMapping(
    ctx: TrustedContext,
    accountId: string,
    mappingKey: string,
    at: Instant,
    tx: Tx,
  ): Promise<boolean>;
};

/** S10 (IF-28): the run's authorization facts; `qualification.decide` is granted on the run. */
export type QualificationRunFacts = {
  authzFacts(
    tx: Tx,
    ctx: TrustedContext,
    target: { readonly kind: 'EXECUTION'; readonly runId: PrefixedId<'run'> },
  ): Promise<AuthzFacts | null>;
};

export type QualificationModuleDeps = {
  readonly engine: QualificationPolicyEngine;
  /**
   * The run `qualification.decide` is checked against (EXECUTION). Without it the command has no
   * resource and the start-up principal-policy check refuses to serve it.
   */
  readonly runs?: QualificationRunFacts;
  readonly runtime: QualificationRuntime;
  readonly prerequisites: QualificationPrerequisiteReader;
  readonly decisions: QualificationDecisionSource;
  readonly scopes: QualificationScopeSource;
  readonly procedures: ProcedureIrReader;
  readonly approvals: QualificationApprovalSource;
  readonly roles: QualificationRoleLookup;
  /** Until S12 is wired the decision rests on S10's cleared gates (`RUNTIME_GATES`). */
  readonly evidence?: QualificationEvidenceSource;
};
