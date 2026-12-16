import { z } from 'zod';

/**
 * S10 module enums (S10 design §3 and §12 P3/P4; S00 §19.3 "Module enums"). Values come from the
 * S10 design tables. The S00 §9 enums S10 uses (`ExecutionState`, `StepState`, `BlockReasonCode`,
 * `ObligationStatus`, …) stay in `../enums.ts`.
 */

/**
 * Kinds of an `execution_checkpoints` row. The first four are S05's `CheckpointKind` (S00 §19.3);
 * the rest are runtime-only and reach S05 as a non-checkpoint `SnapshotPurpose`
 * ({@link contextResolutionFor}). `SANDBOX` is absent: S10 never persists sandbox runs (S10-DR-009).
 */
export const RUNTIME_CHECKPOINT_KINDS = [
  'RUN_START',
  'CONTROLLED_APPROVAL',
  'QUALIFICATION_DECISION',
  'EXTERNAL_APPLICATION',
  'MANUAL_REFRESH',
  'BACKGROUND_REFRESH',
  'MIGRATION',
] as const;
export const RuntimeCheckpointKind = z.enum(RUNTIME_CHECKPOINT_KINDS);
export type RuntimeCheckpointKind = z.infer<typeof RuntimeCheckpointKind>;

/** The S05 `CheckpointKind` values (S00 §19.3). */
export const CONTEXT_CHECKPOINT_KINDS = [
  'RUN_START',
  'CONTROLLED_APPROVAL',
  'QUALIFICATION_DECISION',
  'EXTERNAL_APPLICATION',
] as const satisfies readonly RuntimeCheckpointKind[];
export type ContextCheckpointKind = (typeof CONTEXT_CHECKPOINT_KINDS)[number];

/** How a runtime checkpoint asks S05 to resolve context (S00 §19.3 mapping). */
export type ContextResolutionRequestKind =
  | { readonly purpose: 'CHECKPOINT'; readonly checkpoint: ContextCheckpointKind }
  | { readonly purpose: 'ON_DEMAND' | 'BACKGROUND_REFRESH' };

/**
 * Maps a runtime checkpoint kind to the S05 resolution it needs: manual refresh is `ON_DEMAND`,
 * background refresh is `BACKGROUND_REFRESH`, and migration re-resolves at `CONTROLLED_APPROVAL`
 * (S00 §19.3).
 */
export function contextResolutionFor(kind: RuntimeCheckpointKind): ContextResolutionRequestKind {
  switch (kind) {
    case 'MANUAL_REFRESH':
      return { purpose: 'ON_DEMAND' };
    case 'BACKGROUND_REFRESH':
      return { purpose: 'BACKGROUND_REFRESH' };
    case 'MIGRATION':
      return { purpose: 'CHECKPOINT', checkpoint: 'CONTROLLED_APPROVAL' };
    case 'RUN_START':
    case 'CONTROLLED_APPROVAL':
    case 'QUALIFICATION_DECISION':
    case 'EXTERNAL_APPLICATION':
      return { purpose: 'CHECKPOINT', checkpoint: kind };
  }
}

/** `execution_checkpoints.outcome` (S10-DR-025, S10-DR-007, S10-DR-008). */
export const CHECKPOINT_OUTCOMES = [
  'REAFFIRMED',
  'NEW_DECISION',
  'RESOLUTION_FAILED',
  'NOT_APPLICABLE',
] as const;
export const CheckpointOutcome = z.enum(CHECKPOINT_OUTCOMES);
export type CheckpointOutcome = z.infer<typeof CheckpointOutcome>;

/** `decision_evaluations.evaluation_kind` (S10-DR-027). */
export const DECISION_EVALUATION_KINDS = [
  'CONTEXT_RULES',
  'NODE_CONDITION',
  'OVERRIDE_REEVALUATION',
  'MIGRATION_REEVALUATION',
] as const;
export const DecisionEvaluationKind = z.enum(DECISION_EVALUATION_KINDS);
export type DecisionEvaluationKind = z.infer<typeof DecisionEvaluationKind>;

/** Per-rule result in a decision record (S10-DR-020). */
export const RULE_RESULTS = ['TRUE', 'FALSE', 'UNKNOWN', 'NOT_EVALUATED'] as const;
export const RuleResult = z.enum(RULE_RESULTS);
export type RuleResult = z.infer<typeof RuleResult>;

/** Why a typed decision input is `unknown` although a fact exists (S10-DR-021, design §3.8). */
export const DECISION_INPUT_EXCLUSION_REASONS = [
  'AI_SUGGESTION_NOT_AUTHORITATIVE',
  'DISCOVERY_NOT_VERIFIED',
  'COVERAGE_INSUFFICIENT',
  'STALE',
] as const;
export const DecisionInputExclusionReason = z.enum(DECISION_INPUT_EXCLUSION_REASONS);
export type DecisionInputExclusionReason = z.infer<typeof DecisionInputExclusionReason>;

/** Sticky activation flag of an obligation instance (S10-DR-041). */
export const OBLIGATION_ACTIVATION_STATES = [
  'ACTIVATED_BY_CURRENT_DECISION',
  'NOT_ACTIVATED_BY_CURRENT_DECISION',
] as const;
export const ObligationActivationState = z.enum(OBLIGATION_ACTIVATION_STATES);
export type ObligationActivationState = z.infer<typeof ObligationActivationState>;

/** IR obligation applicability (S10-DR-040). */
export const OBLIGATION_APPLICABILITIES = [
  'ALWAYS',
  'ALWAYS_BEFORE_QUALIFICATION',
  'ACTIVATED_BY_RULE',
] as const;
export const ObligationApplicability = z.enum(OBLIGATION_APPLICABILITIES);
export type ObligationApplicability = z.infer<typeof ObligationApplicability>;

/** IR reuse policy of a satisfied obligation after a new decision (S10-DR-043, ADR-013). */
export const OBLIGATION_REUSE_POLICIES = ['SAME_SUPPORTING_FACTS', 'NEVER'] as const;
export const ObligationReusePolicy = z.enum(OBLIGATION_REUSE_POLICIES);
export type ObligationReusePolicy = z.infer<typeof ObligationReusePolicy>;

/** `execution_obligations.review_required.reason` (S10-DR-043, BND-007). */
export const OBLIGATION_REVIEW_REASONS = [
  'SUPPORTING_FACTS_CHANGED',
  'SCOPE_CHANGED',
  'EVIDENCE_INVALIDATED',
  'REUSE_NEVER',
] as const;
export const ObligationReviewReason = z.enum(OBLIGATION_REVIEW_REASONS);
export type ObligationReviewReason = z.infer<typeof ObligationReviewReason>;

/** `recordObligationDisposition` item actions (S10-DR-044–046). */
export const OBLIGATION_DISPOSITION_ACTIONS = [
  'REOPEN_WORK',
  'ACTIVATE_WORK',
  'ACCEPT_PRIOR_SATISFACTION',
  'RETIRE',
] as const;
export const ObligationDispositionAction = z.enum(OBLIGATION_DISPOSITION_ACTIONS);
export type ObligationDispositionAction = z.infer<typeof ObligationDispositionAction>;

/** `step_executions.activation_kind` (design §3.3). */
export const STEP_ACTIVATION_KINDS = [
  'GRAPH',
  'OBLIGATION_REOPEN',
  'OBLIGATION_ACTIVATION',
  'MIGRATION',
  'RETRY',
  'LOOP',
] as const;
export const StepActivationKind = z.enum(STEP_ACTIVATION_KINDS);
export type StepActivationKind = z.infer<typeof StepActivationKind>;

/** `step_executions.skip_reason.kind`; `SKIPPED` comes only from dead-path elimination (S10-DR-013). */
export const STEP_SKIP_REASON_KINDS = [
  'BRANCH_NOT_TAKEN',
  'JOIN_SATISFIED',
  'LOOP_EXITED',
] as const;
export const StepSkipReasonKind = z.enum(STEP_SKIP_REASON_KINDS);
export type StepSkipReasonKind = z.infer<typeof StepSkipReasonKind>;

/** Why S10 tells S11 a human step closed (`HumanTaskGateway.onStepClosed`). */
export const STEP_CLOSURE_REASONS = [
  'COMPLETED',
  'CANCELLED',
  'SKIPPED',
  'WAIVED',
  'REOPENED',
  'MIGRATED',
  'RUN_TERMINAL',
  'OUTCOME_RESOLVED',
] as const;
export const StepClosureReason = z.enum(STEP_CLOSURE_REASONS);
export type StepClosureReason = z.infer<typeof StepClosureReason>;

/** Next permitted action kind on a `BlockReason` (S10-DR-014, design §3.8 and §5.6). */
export const NEXT_ACTION_KINDS = [
  'REFRESH_CONTEXT',
  'RESOLVE_SCOPE',
  'SUBMIT_EVIDENCE',
  'AWAIT_ASSESSMENT',
  'AWAIT_APPROVAL',
  'CONTACT_ROLE',
  'RESOLVE_OBLIGATION_REVIEW',
  'RETRY_ACTION',
  'AWAIT_EXTERNAL',
  'AWAIT_HOLD_RELEASE',
  'AWAIT_MIGRATION',
  'COMPLETE_PREREQUISITE',
] as const;
export const NextActionKind = z.enum(NEXT_ACTION_KINDS);
export type NextActionKind = z.infer<typeof NextActionKind>;

/** `execution_runs.terminal.outcome` (design §3.1). */
export const EXECUTION_TERMINAL_OUTCOMES = [
  'SUCCESS',
  'EXCEPTION',
  'FAILURE',
  'CANCELLED',
  'TERMINATED',
] as const;
export const ExecutionTerminalOutcome = z.enum(EXECUTION_TERMINAL_OUTCOMES);
export type ExecutionTerminalOutcome = z.infer<typeof ExecutionTerminalOutcome>;

/** Terminal `ExecutionState`s: no outgoing transitions (design §5.1, INV-09). */
export const EXECUTION_TERMINAL_STATES = [
  'COMPLETED',
  'COMPLETED_WITH_EXCEPTION',
  'FAILED',
  'CANCELLED',
  'TERMINATED',
] as const;
export type ExecutionTerminalState = (typeof EXECUTION_TERMINAL_STATES)[number];

/** Terminal `StepState`s: never left; rework creates a new attempt row (S10-DR-011). */
export const STEP_TERMINAL_STATES = [
  'COMPLETED',
  'SKIPPED',
  'WAIVED',
  'FAILED',
  'CANCELLED',
] as const;
export type StepTerminalState = (typeof STEP_TERMINAL_STATES)[number];

/** Terminal `ObligationStatus`es (design §5.3). */
export const OBLIGATION_TERMINAL_STATUSES = ['WAIVED', 'RETIRED', 'TRANSFERRED'] as const;
export type ObligationTerminalStatus = (typeof OBLIGATION_TERMINAL_STATUSES)[number];

/** Data origins a persisted run may carry; `SANDBOX` runs are never persisted (S10-DR-009). */
export const RUNTIME_DATA_ORIGINS = ['LIVE', 'SYNTHETIC'] as const;
export const RuntimeDataOrigin = z.enum(RUNTIME_DATA_ORIGINS);
export type RuntimeDataOrigin = z.infer<typeof RuntimeDataOrigin>;

/** `execution_variables.sensitivity`; `RESTRICTED` values never reach events or logs. */
export const EXECUTION_VARIABLE_SENSITIVITIES = [
  'PUBLIC',
  'INTERNAL',
  'CONFIDENTIAL',
  'RESTRICTED',
] as const;
export const ExecutionVariableSensitivity = z.enum(EXECUTION_VARIABLE_SENSITIVITIES);
export type ExecutionVariableSensitivity = z.infer<typeof ExecutionVariableSensitivity>;

/** `execution_variables.source` (design §3.2). */
export const EXECUTION_VARIABLE_SOURCES = [
  'INPUT',
  'NODE_OUTPUT',
  'DECISION_OUTPUT',
  'SYSTEM',
  'MIGRATION',
] as const;
export const ExecutionVariableSource = z.enum(EXECUTION_VARIABLE_SOURCES);
export type ExecutionVariableSource = z.infer<typeof ExecutionVariableSource>;

/** `runtime_timers.kind`; R1 uses the first two (design §3.7). */
export const RUNTIME_TIMER_KINDS = [
  'RETRY_BACKOFF',
  'RECONCILE',
  'WAIT',
  'NODE_TIMEOUT',
  'ESCALATION',
  'SLO_CHECK',
] as const;
export const RuntimeTimerKind = z.enum(RUNTIME_TIMER_KINDS);
export type RuntimeTimerKind = z.infer<typeof RuntimeTimerKind>;

/** `runtime_timers.status` (design §3.7). */
export const RUNTIME_TIMER_STATUSES = [
  'SCHEDULED',
  'FIRED',
  'CANCELLED',
  'SUPERSEDED',
  'DEFERRED',
] as const;
export const RuntimeTimerStatus = z.enum(RUNTIME_TIMER_STATUSES);
export type RuntimeTimerStatus = z.infer<typeof RuntimeTimerStatus>;

/**
 * Hold vocabulary of the `HoldQuery` port (S14 design §3.7 and §4, S14 P4). S10 defines the port;
 * S14 owns the values and may move them to `contracts/src/change` without changing them.
 */
export const HOLD_TARGET_KINDS = [
  'EXECUTION_RUN',
  'PROCEDURE_VERSIONS',
  'QUALIFICATION_SCOPE',
] as const;
export type HoldTargetKind = (typeof HOLD_TARGET_KINDS)[number];

export const HOLD_ORIGINS = [
  'CHANGE_POLICY_AUTOMATIC',
  'CHANGE_CLASSIFICATION',
  'CHANGE_DISPOSITION',
  'MANUAL',
] as const;
export type HoldOrigin = (typeof HOLD_ORIGINS)[number];

export const HOLD_REASON_CODES = [
  'SOURCE_CHANGE_UNASSESSED',
  'MATERIAL_CHANGE_PENDING_DISPOSITION',
  'URGENT_CONTROL_CHANGE',
  'MIGRATION_PENDING',
  'REQUALIFICATION_PENDING',
  'NEW_VERSION_NOT_EFFECTIVE',
  'MANUAL',
] as const;
export type HoldReasonCode = (typeof HOLD_REASON_CODES)[number];

export const HOLD_MATCH_BASES = [
  'RUN',
  'RUN_NODE',
  'PROCEDURE_VERSION_SCOPE',
  'QUALIFICATION_SCOPE',
  'SCOPE_UNRESOLVED_FAIL_CLOSED',
] as const;
export type HoldMatchBasis = (typeof HOLD_MATCH_BASES)[number];

/** Scope dimensions a hold target names (S14 design §3.7 `ScopeDimension`). */
export const HOLD_SCOPE_DIMENSIONS = [
  'supplierId',
  'supplierSiteId',
  'receivingPlantId',
  'subjectKind',
  'componentId',
  'componentRevision',
  'familyId',
  'processId',
] as const;
export type HoldScopeDimension = (typeof HOLD_SCOPE_DIMENSIONS)[number];
