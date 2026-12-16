/**
 * @procedureos/runtime-core — the pure execution engine (S10, IF-27): state types, the injected
 * environment, transition tables and derived state. No I/O, clock, randomness or environment
 * access (S00 §6 rule 2): the shell passes time, IDs and the S06 evaluator in `RuntimeEnv`.
 */

/** Recorded on every decision as `runtime_core_version`; equals this package's version. */
export const RUNTIME_CORE_VERSION = '0.1.0';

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
