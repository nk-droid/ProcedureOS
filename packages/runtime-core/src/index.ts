/**
 * @procedureos/runtime-core — the pure execution engine (S10, IF-27): state types, the injected
 * environment, transition tables and derived state. No I/O, clock, randomness or environment
 * access (S00 §6 rule 2): the shell passes time, IDs and the S06 evaluator in `RuntimeEnv`.
 */

export { RUNTIME_CORE_VERSION } from './version.js';

export type * from './types/state.js';
export type * from './types/inputs.js';
export type * from './types/effects.js';
export type * from './types/ir-view.js';
export type {
  IdSource,
  RuntimeEnv,
  RuntimeEvalErrorCode,
  RuntimeEvalResult,
  RuntimeEvaluator,
  RuntimeExpr,
} from './types/env.js';
export { DEFAULT_MAX_AUTO_TRANSITIONS } from './types/env.js';
export { createRuntimeEnv, listIdSource, sequentialIdSource } from './env/env.js';
export {
  EXECUTION_TRANSITIONS,
  isTerminalExecutionState,
  resolveExecutionTransition,
} from './machine/execution.js';
export type {
  ExecutionGuardFacts,
  ExecutionTransition,
  ExecutionTrigger,
  TransitionResolution,
} from './machine/execution.js';
export {
  STEP_COMMAND_TRIGGERS,
  STEP_TRANSITIONS,
  isTerminalStepState,
  resolveStepTransition,
  stepWaivable,
} from './machine/step.js';
export type {
  EvidenceGateSummary,
  StepGuardFacts,
  StepTransition,
  StepTrigger,
} from './machine/step.js';
export { GUARD_FACT_MISSING } from './machine/guards.js';
export type { GuardFailure, GuardOutcome } from './machine/guards.js';
export { deriveExecutionState } from './machine/derive.js';
export { SUPPORTED_IR_MAJOR, adaptIr, nodeById } from './ir/adapter.js';
export type { IrAdaptResult, IrAdapterIssue } from './ir/adapter.js';
export { INPUTS_ROOT, bindingsOf, buildInputs, plainOf } from './decision/inputs.js';
export type { DecisionSnapshot, RunInputValues } from './decision/inputs.js';
export { DECISION_REASON_CODES, evaluateRules } from './decision/evaluate.js';
export type { RuleEvaluation } from './decision/evaluate.js';
export {
  evaluationHash,
  materialInputNames,
  materialInputsHash,
  supportingValuesHash,
} from './decision/material-hash.js';
export { decisionApplication, decisionRecord, evaluateDecision } from './decision/record.js';
export type {
  DecisionEvaluation,
  DecisionRecordMeta,
  EvaluateDecisionInput,
} from './decision/record.js';
export {
  OBLIGATION_TRANSITIONS,
  assertObligationTransition,
  isTerminalObligationStatus,
} from './obligations/transitions.js';
export type {
  ObligationTransition,
  ObligationTransitionCheck,
  ObligationTransitionContext,
  ObligationTrigger,
} from './obligations/transitions.js';
export {
  NO_SUPPORTING_FACTS,
  compatible,
  incompatibility,
  supportingFactsHash,
} from './obligations/compatibility.js';
export { applicableKeys, materializeObligations } from './obligations/materialize.js';
export type { MaterializeResult } from './obligations/materialize.js';
export { MAIN_TOKEN, byTokenAndNode, currentStep } from './graph/tokens.js';
export {
  EXCEPTION_TOKENS,
  chooseEdge,
  defaultOutcome,
  outgoing,
  routeToken,
} from './graph/traverse.js';
export type { GuardTruth } from './graph/traverse.js';
export { deadNodes } from './graph/dead-path.js';
export {
  CONTEXT_BLOCK_CODES,
  DEFAULT_NEXT_ACTION,
  blockReason,
  mergeBlockReasons,
  withoutCodes,
} from './blocks/reasons.js';
export type { BlockReasonOptions } from './blocks/reasons.js';
export { assessFreshness } from './checkpoint/freshness.js';
export type { FreshnessAssessment } from './checkpoint/freshness.js';
export { activeGateReason, evaluateCompletion, obligationBlocks } from './completion/evaluate.js';
export type { CompletionResult } from './completion/evaluate.js';
export { missingPrerequisites, upstreamNodes } from './completion/prerequisites.js';
export { reduce, startExecution } from './reducer.js';
export type { StartExecutionInput } from './reducer.js';
export { PDL_EVALUATOR, typeRunInputs } from './run-inputs.js';
export type { TypedRunInputs } from './run-inputs.js';
