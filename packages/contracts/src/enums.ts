import { z } from 'zod';

/**
 * Canonical enumerations (S00 architecture §9, T02-001). Values change only through PRG-CC;
 * `test/fixtures/s00-section-9-enums.txt` is the verbatim table these are checked against.
 * PDL-visible enums keep their lowercase spelling (`NodeType`, `JoinPolicy`, `FactState`).
 */
export const CANONICAL_ENUMS = {
  ProcedureLifecycleState: [
    'DRAFT',
    'IN_REVIEW',
    'APPROVED',
    'PUBLISHED',
    'SUPERSEDED',
    'SUSPENDED',
    'RETIRED',
  ],
  ExecutionState: [
    'DRAFT',
    'READY',
    'RUNNING',
    'WAITING',
    'BLOCKED',
    'PAUSED',
    'COMPLETED',
    'COMPLETED_WITH_EXCEPTION',
    'FAILED',
    'CANCELLED',
    'TERMINATED',
  ],
  StepState: [
    'LOCKED',
    'READY',
    'ASSIGNED',
    'IN_PROGRESS',
    'WAITING_APPROVAL',
    'WAITING_EXTERNAL',
    'COMPLETED',
    'SKIPPED',
    'WAIVED',
    'BLOCKED',
    'FAILED',
    'CANCELLED',
  ],
  BlockReasonCode: [
    'PREREQUISITE_INCOMPLETE',
    'CONTEXT_INCOMPLETE',
    'CONTEXT_STALE',
    'CONTEXT_CONFLICT',
    'SCOPE_AMBIGUOUS',
    'EVIDENCE_MISSING',
    'EVIDENCE_NOT_ACCEPTED',
    'APPROVAL_PENDING',
    'HOLD_ACTIVE',
    'NON_WAIVABLE_BLOCKER',
    'EXTERNAL_PENDING',
    'INTEGRATION_FAILED',
    'OBLIGATION_REQUIRES_REVIEW',
    'MIGRATION_PENDING',
  ],
  NodeType: [
    'start',
    'human_task',
    'approval',
    'decision',
    'service_action',
    'validation',
    'evidence_collection',
    'wait',
    'parallel_split',
    'parallel_join',
    'subprocedure',
    'compensation',
    'end',
  ],
  JoinPolicy: ['all', 'any', 'n_of_m'],
  ApprovalOutcome: ['APPROVE', 'REJECT', 'REQUEST_CHANGES'],
  FactState: ['known', 'unknown', 'stale', 'conflict'],
  CoverageState: [
    'COMPLETE_WITHIN_DECLARED_SCOPE',
    'PARTIAL',
    'UNAVAILABLE',
    'ACCESS_LIMITED',
    'UNSUPPORTED',
    'UNKNOWN',
  ],
  ProvenanceClass: [
    'AUTHORITATIVE_SOURCE',
    'USER_PROVIDED',
    'DERIVED',
    'AI_SUGGESTION',
    'UNVERIFIED_EXTERNAL',
  ],
  QueryMethod: ['TEAMWORK_GRAPH', 'DIRECT_SOURCE_API', 'HUMAN_PROVIDED', 'OFFLINE_FIXTURE'],
  VerificationStatus: [
    'VERIFIED_BY_AUTHORITATIVE_SOURCE',
    'DISCOVERED_UNVERIFIED',
    'HUMAN_ASSERTED',
    'NOT_VERIFIABLE',
  ],
  AccessContext: ['INVOKING_USER', 'APP_SERVICE_PRINCIPAL', 'SANDBOX_USER'],
  MappingMethod: ['STABLE_ID_EXACT', 'REVIEWED_MAPPING', 'UNREVIEWED_CANDIDATE'],
  DecisionRoute: ['STANDARD', 'ENHANCED', 'CONTEXT_REVIEW', 'HOLD'],
  ObligationLifecycle: ['EXECUTION_GATE', 'QUALIFICATION_CONDITION'],
  ObligationStatus: [
    'ACTIVE',
    'SATISFIED',
    'REQUIRES_REVIEW',
    'WAIVED',
    'RETIRED',
    'BREACHED',
    'TRANSFERRED',
  ],
  QualificationDisposition: [
    'PENDING',
    'QUALIFIED',
    'QUALIFIED_WITH_RESTRICTIONS',
    'ON_HOLD',
    'SUSPENDED',
    'EXPIRED',
    'REVOKED',
  ],
  DecisionAuthorityMode: ['INTERNAL_RECORD', 'EXTERNAL_SYSTEM'],
  ExternalApplicationStatus: ['NOT_APPLICABLE', 'PENDING', 'ACKNOWLEDGED', 'FAILED', 'UNKNOWN'],
  QualificationSubjectKind: ['COMPONENT_REVISION', 'COMPONENT_FAMILY', 'MANUFACTURING_PROCESS'],
  FindingDisposition: ['OPEN', 'DISPOSITIONED', 'CLOSED'],
  FindingContainment: ['NOT_STARTED', 'IN_PROGRESS', 'CONTAINED', 'FAILED'],
  FindingCorrectiveAction: ['NOT_STARTED', 'IN_PROGRESS', 'IMPLEMENTED'],
  FindingEffectiveness: [
    'NOT_REQUIRED',
    'PENDING_VERIFICATION',
    'VERIFIED_EFFECTIVE',
    'VERIFIED_INEFFECTIVE',
  ],
  FindingApplicability: ['APPLICABLE', 'NOT_APPLICABLE', 'UNRESOLVED'],
  EvidenceVerificationMethod: [
    'SUBMITTED_UNVERIFIED',
    'HUMAN_ATTESTED',
    'SOURCE_CONFIRMED',
    'NOT_VERIFIABLE_BY_CONFIGURED_METHOD',
  ],
  EvidenceAcceptance: ['PENDING', 'ACCEPTED', 'REJECTED', 'INVALIDATED'],
  EvidenceCheckResult: ['PASS', 'FAIL', 'NOT_EVALUATED', 'NOT_APPLICABLE'],
  DeviationClassification: [
    'NONCONFORMANCE',
    'EXCEPTION',
    'WAIVER_REQUEST',
    'TECHNICAL_FAILURE',
    'DATA_QUALITY_ISSUE',
  ],
  DeviationStatus: ['OPEN', 'IN_REVIEW', 'CONTAINED', 'RESOLVED', 'CLOSED', 'REJECTED'],
  WaiverStatus: ['REQUESTED', 'APPROVED', 'REJECTED', 'EXPIRED', 'REVOKED'],
  ChangeClass: [
    'EDITORIAL',
    'CLARIFICATION_REQUIRING_REVIEW',
    'MATERIAL_OBLIGATION_CHANGE',
    'URGENT_CONTROL_CHANGE',
  ],
  ChangeReviewStatus: [
    'UNASSESSED',
    'IN_TRIAGE',
    'CLASSIFIED',
    'DRAFT_IN_PROGRESS',
    'PUBLISHED',
    'CLOSED_NO_ACTION',
    'CLOSED',
  ],
  ImpactTargetKind: [
    'NEW_EXECUTIONS',
    'EXECUTION_IN_PROGRESS',
    'COMPLETED_EXECUTION',
    'CURRENT_QUALIFICATION',
  ],
  ImpactOutcome: ['UNCHANGED', 'AFFECTED', 'UNABLE_TO_DETERMINE'],
  ChangeDispositionKind: [
    'CONTINUE_ON_PINNED_VERSION',
    'PAUSE_PENDING_REVIEW',
    'MIGRATE',
    'CANCEL',
    'START_CORRECTIVE_OR_REQUALIFICATION',
  ],
  HoldStatus: ['ACTIVE', 'RELEASED', 'SUPERSEDED'],
  ControlledActionKind: [
    'STEP_COMPLETION',
    'APPROVAL_DECISION',
    'QUALIFICATION_DECISION',
    'EXTERNAL_APPLICATION',
    'EXECUTION_START',
    'ALL_CONTROLLED',
  ],
  MigrationPlanStatus: [
    'DRAFT',
    'PENDING_APPROVAL',
    'APPROVED',
    'APPLIED',
    'REJECTED',
    'INVALIDATED_STALE',
  ],
  NodeMappingClass: [
    'UNCHANGED',
    'ADDED',
    'REMOVED',
    'MODIFIED',
    'SPLIT',
    'MERGED',
    'INCOMPATIBLE',
  ],
  EvidenceMigrationClass: [
    'REUSABLE',
    'REQUIRES_ADDITIONAL_VERIFICATION',
    'INVALID_FOR_TARGET',
    'HISTORICAL_ONLY',
  ],
  DiffClass: [
    'NODE_ADDED',
    'NODE_REMOVED',
    'DISPLAY_ONLY',
    'ASSIGNMENT_CHANGED',
    'IO_SCHEMA_CHANGED',
    'CONDITION_CHANGED',
    'EVIDENCE_CHANGED',
    'APPROVAL_POLICY_CHANGED',
    'ACTION_CHANGED',
    'EXCEPTION_PATH_CHANGED',
    'COMPLETION_CHANGED',
    'DEPENDENCY_CHANGED',
    'SCOPE_CHANGED',
    'CONTEXT_CONTRACT_CHANGED',
    'RULE_CHANGED',
    'OBLIGATION_CHANGED',
    'DISPOSITION_POLICY_CHANGED',
    'EFFECTIVITY_CHANGED',
  ],
  DiagnosticSeverity: ['ERROR', 'WARNING', 'INFO', 'HINT'],
  ClauseReviewStatus: [
    'UNREVIEWED',
    'MAPPED_RULE',
    'MAPPED_OBLIGATION',
    'MAPPED_INSTRUCTION',
    'UNRESOLVED',
    'OUT_OF_SCOPE',
  ],
  ExtractionItemStatus: ['PROPOSED', 'ACCEPTED', 'EDITED', 'REJECTED'],
  GroundingClass: ['EXPLICIT_SOURCE', 'INFERRED_INTERPRETATION', 'UNGROUNDED_SUGGESTION'],
  AgentToolClass: ['READ', 'DRAFT', 'NOTIFY', 'CONTROLLED'],
  DataOrigin: ['LIVE', 'SYNTHETIC', 'SANDBOX', 'RETROSPECTIVE'],
  InstrumentationBoundary: ['PROCEDUREOS_EVENTS_ONLY', 'NAMED_CONNECTED_SYSTEMS', 'COMBINED'],
  ClaimStatus: ['HYPOTHESIS', 'OBSERVED', 'INCONCLUSIVE', 'CONTRADICTED'],
  ClaimEvidenceCategory: [
    'PRACTITIONER_OBSERVATION',
    'ACTUAL_USER_TASK',
    'REPRESENTATIVE_INTERNAL_SESSION',
    'SYNTHETIC_ACCEPTANCE_FIXTURE',
    'ENGINEERING_BENCHMARK',
    'DOCUMENTED_COMPARATOR_CAPABILITY',
  ],
  IntegrationJobStatus: [
    'INTENT_RECORDED',
    'DISPATCHED',
    'SUCCEEDED',
    'FAILED_RETRYABLE',
    'FAILED_PERMANENT',
    'UNKNOWN',
    'RECONCILED',
    'DEAD_LETTERED',
  ],
} as const satisfies Record<string, readonly [string, ...string[]]>;

export type CanonicalEnumName = keyof typeof CANONICAL_ENUMS;

/** (version) VER-001 */
export const ProcedureLifecycleState = z.enum(CANONICAL_ENUMS.ProcedureLifecycleState);
export type ProcedureLifecycleState = z.infer<typeof ProcedureLifecycleState>;

/** §9.1 */
export const ExecutionState = z.enum(CANONICAL_ENUMS.ExecutionState);
export type ExecutionState = z.infer<typeof ExecutionState>;

/** §9.1; `SKIPPED` ≠ `WAIVED` */
export const StepState = z.enum(CANONICAL_ENUMS.StepState);
export type StepState = z.infer<typeof StepState>;

/** RUN-006 */
export const BlockReasonCode = z.enum(CANONICAL_ENUMS.BlockReasonCode);
export type BlockReasonCode = z.infer<typeof BlockReasonCode>;

/** §8.3 (PDL values lowercase) */
export const NodeType = z.enum(CANONICAL_ENUMS.NodeType);
export type NodeType = z.infer<typeof NodeType>;

/** §9.3 */
export const JoinPolicy = z.enum(CANONICAL_ENUMS.JoinPolicy);
export type JoinPolicy = z.infer<typeof JoinPolicy>;

/** HUM-003 */
export const ApprovalOutcome = z.enum(CANONICAL_ENUMS.ApprovalOutcome);
export type ApprovalOutcome = z.infer<typeof ApprovalOutcome>;

/** (PDL-visible) §8.5, CDR-005 */
export const FactState = z.enum(CANONICAL_ENUMS.FactState);
export type FactState = z.infer<typeof FactState>;

/** CDR-004 */
export const CoverageState = z.enum(CANONICAL_ENUMS.CoverageState);
export type CoverageState = z.infer<typeof CoverageState>;

/** CTX-005 */
export const ProvenanceClass = z.enum(CANONICAL_ENUMS.ProvenanceClass);
export type ProvenanceClass = z.infer<typeof ProvenanceClass>;

/** CDR-003; `OFFLINE_FIXTURE` never in LIVE data */
export const QueryMethod = z.enum(CANONICAL_ENUMS.QueryMethod);
export type QueryMethod = z.infer<typeof QueryMethod>;

/** (fact) CDR-003 */
export const VerificationStatus = z.enum(CANONICAL_ENUMS.VerificationStatus);
export type VerificationStatus = z.infer<typeof VerificationStatus>;

/** D-11 */
export const AccessContext = z.enum(CANONICAL_ENUMS.AccessContext);
export type AccessContext = z.infer<typeof AccessContext>;

/** CDR-002; only first two establish applicability */
export const MappingMethod = z.enum(CANONICAL_ENUMS.MappingMethod);
export type MappingMethod = z.infer<typeof MappingMethod>;

/** (reference package) §8.5 */
export const DecisionRoute = z.enum(CANONICAL_ENUMS.DecisionRoute);
export type DecisionRoute = z.infer<typeof DecisionRoute>;

/** QLF-013 */
export const ObligationLifecycle = z.enum(CANONICAL_ENUMS.ObligationLifecycle);
export type ObligationLifecycle = z.infer<typeof ObligationLifecycle>;

/** CDR-012; `RETIRED` only by authorized disposition; `BREACHED` only for qualification conditions; `TRANSFERRED` only by migration */
export const ObligationStatus = z.enum(CANONICAL_ENUMS.ObligationStatus);
export type ObligationStatus = z.infer<typeof ObligationStatus>;

/** §9.1.1 */
export const QualificationDisposition = z.enum(CANONICAL_ENUMS.QualificationDisposition);
export type QualificationDisposition = z.infer<typeof QualificationDisposition>;

/** BND-001 */
export const DecisionAuthorityMode = z.enum(CANONICAL_ENUMS.DecisionAuthorityMode);
export type DecisionAuthorityMode = z.infer<typeof DecisionAuthorityMode>;

/** §9.1.1, BND-003 */
export const ExternalApplicationStatus = z.enum(CANONICAL_ENUMS.ExternalApplicationStatus);
export type ExternalApplicationStatus = z.infer<typeof ExternalApplicationStatus>;

/** QLF-001 */
export const QualificationSubjectKind = z.enum(CANONICAL_ENUMS.QualificationSubjectKind);
export type QualificationSubjectKind = z.infer<typeof QualificationSubjectKind>;

/** `FindingDomainState.disposition` (separate field). QLF-005 */
export const FindingDisposition = z.enum(CANONICAL_ENUMS.FindingDisposition);
export type FindingDisposition = z.infer<typeof FindingDisposition>;

/** `FindingDomainState.containment` (separate field). QLF-005 */
export const FindingContainment = z.enum(CANONICAL_ENUMS.FindingContainment);
export type FindingContainment = z.infer<typeof FindingContainment>;

/** `FindingDomainState.correctiveAction` (separate field). QLF-005 */
export const FindingCorrectiveAction = z.enum(CANONICAL_ENUMS.FindingCorrectiveAction);
export type FindingCorrectiveAction = z.infer<typeof FindingCorrectiveAction>;

/** `FindingDomainState.effectiveness` (separate field). QLF-005 */
export const FindingEffectiveness = z.enum(CANONICAL_ENUMS.FindingEffectiveness);
export type FindingEffectiveness = z.infer<typeof FindingEffectiveness>;

/** QLF-004 */
export const FindingApplicability = z.enum(CANONICAL_ENUMS.FindingApplicability);
export type FindingApplicability = z.infer<typeof FindingApplicability>;

/** BND-005 */
export const EvidenceVerificationMethod = z.enum(CANONICAL_ENUMS.EvidenceVerificationMethod);
export type EvidenceVerificationMethod = z.infer<typeof EvidenceVerificationMethod>;

/** BND-005 */
export const EvidenceAcceptance = z.enum(CANONICAL_ENUMS.EvidenceAcceptance);
export type EvidenceAcceptance = z.infer<typeof EvidenceAcceptance>;

/** (per dimension: schema, applicability, freshness, integrity) BND-005 */
export const EvidenceCheckResult = z.enum(CANONICAL_ENUMS.EvidenceCheckResult);
export type EvidenceCheckResult = z.infer<typeof EvidenceCheckResult>;

/** §6.5 */
export const DeviationClassification = z.enum(CANONICAL_ENUMS.DeviationClassification);
export type DeviationClassification = z.infer<typeof DeviationClassification>;

/** AUD-005 */
export const DeviationStatus = z.enum(CANONICAL_ENUMS.DeviationStatus);
export type DeviationStatus = z.infer<typeof DeviationStatus>;

/** AUD-006 */
export const WaiverStatus = z.enum(CANONICAL_ENUMS.WaiverStatus);
export type WaiverStatus = z.infer<typeof WaiverStatus>;

/** CHG-002 */
export const ChangeClass = z.enum(CANONICAL_ENUMS.ChangeClass);
export type ChangeClass = z.infer<typeof ChangeClass>;

/** CHG-001/002 */
export const ChangeReviewStatus = z.enum(CANONICAL_ENUMS.ChangeReviewStatus);
export type ChangeReviewStatus = z.infer<typeof ChangeReviewStatus>;

/** CHG-004 */
export const ImpactTargetKind = z.enum(CANONICAL_ENUMS.ImpactTargetKind);
export type ImpactTargetKind = z.infer<typeof ImpactTargetKind>;

/** CHG-004 */
export const ImpactOutcome = z.enum(CANONICAL_ENUMS.ImpactOutcome);
export type ImpactOutcome = z.infer<typeof ImpactOutcome>;

/** CHG-005 */
export const ChangeDispositionKind = z.enum(CANONICAL_ENUMS.ChangeDispositionKind);
export type ChangeDispositionKind = z.infer<typeof ChangeDispositionKind>;

/** CHG-009 */
export const HoldStatus = z.enum(CANONICAL_ENUMS.HoldStatus);
export type HoldStatus = z.infer<typeof HoldStatus>;

/** (hold targets) §9.2 */
export const ControlledActionKind = z.enum(CANONICAL_ENUMS.ControlledActionKind);
export type ControlledActionKind = z.infer<typeof ControlledActionKind>;

/** CHG-007 */
export const MigrationPlanStatus = z.enum(CANONICAL_ENUMS.MigrationPlanStatus);
export type MigrationPlanStatus = z.infer<typeof MigrationPlanStatus>;

/** §6.4 */
export const NodeMappingClass = z.enum(CANONICAL_ENUMS.NodeMappingClass);
export type NodeMappingClass = z.infer<typeof NodeMappingClass>;

/** CHG-008 */
export const EvidenceMigrationClass = z.enum(CANONICAL_ENUMS.EvidenceMigrationClass);
export type EvidenceMigrationClass = z.infer<typeof EvidenceMigrationClass>;

/** §10.2, §8.7; each carries `material: boolean` */
export const DiffClass = z.enum(CANONICAL_ENUMS.DiffClass);
export type DiffClass = z.infer<typeof DiffClass>;

/** CMP-011 */
export const DiagnosticSeverity = z.enum(CANONICAL_ENUMS.DiagnosticSeverity);
export type DiagnosticSeverity = z.infer<typeof DiagnosticSeverity>;

/** (coverage ledger) SRC-011 */
export const ClauseReviewStatus = z.enum(CANONICAL_ENUMS.ClauseReviewStatus);
export type ClauseReviewStatus = z.infer<typeof ClauseReviewStatus>;

/** AI-006 */
export const ExtractionItemStatus = z.enum(CANONICAL_ENUMS.ExtractionItemStatus);
export type ExtractionItemStatus = z.infer<typeof ExtractionItemStatus>;

/** AI-002/003 */
export const GroundingClass = z.enum(CANONICAL_ENUMS.GroundingClass);
export type GroundingClass = z.infer<typeof GroundingClass>;

/** D-13 */
export const AgentToolClass = z.enum(CANONICAL_ENUMS.AgentToolClass);
export type AgentToolClass = z.infer<typeof AgentToolClass>;

/** D-25 */
export const DataOrigin = z.enum(CANONICAL_ENUMS.DataOrigin);
export type DataOrigin = z.infer<typeof DataOrigin>;

/** ANL-001 */
export const InstrumentationBoundary = z.enum(CANONICAL_ENUMS.InstrumentationBoundary);
export type InstrumentationBoundary = z.infer<typeof InstrumentationBoundary>;

/** VAL-001 */
export const ClaimStatus = z.enum(CANONICAL_ENUMS.ClaimStatus);
export type ClaimStatus = z.infer<typeof ClaimStatus>;

/** §27.2 */
export const ClaimEvidenceCategory = z.enum(CANONICAL_ENUMS.ClaimEvidenceCategory);
export type ClaimEvidenceCategory = z.infer<typeof ClaimEvidenceCategory>;

/** BND-003, INT-008 */
export const IntegrationJobStatus = z.enum(CANONICAL_ENUMS.IntegrationJobStatus);
export type IntegrationJobStatus = z.infer<typeof IntegrationJobStatus>;
