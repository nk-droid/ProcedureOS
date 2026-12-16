import type { ExecutionState, StepState } from '@procedureos/contracts';
import type { ExecRun, ExecStep } from '../types/state.js';
import { isTerminalExecutionState } from './execution.js';
import { isTerminalStepState } from './step.js';

/** Step states in which someone can act now (S10-DR-012 `RUNNING`). */
const ACTIONABLE_STEP_STATES: readonly StepState[] = [
  'READY',
  'ASSIGNED',
  'IN_PROGRESS',
  'WAITING_APPROVAL',
];

/**
 * The run's execution state after a unit of work (S10-DR-012). Terminal states and the explicit
 * `PAUSED` and `READY` states are kept; otherwise, in precedence order: a run-level block is
 * `BLOCKED`; any actionable step is `RUNNING`; any blocked step is `BLOCKED`; steps all waiting on
 * an external system are `WAITING`. Active steps are those neither `LOCKED` nor terminal. A run
 * with no active step is between auto-transitions and stays `RUNNING`.
 */
export function deriveExecutionState(
  run: Pick<ExecRun, 'state' | 'blockReasons'>,
  steps: readonly Pick<ExecStep, 'state'>[],
): ExecutionState {
  if (isTerminalExecutionState(run.state)) return run.state;
  if (run.state === 'PAUSED' || run.state === 'READY' || run.state === 'DRAFT') return run.state;
  if (run.blockReasons.length > 0) return 'BLOCKED';
  const active = steps.filter((s) => s.state !== 'LOCKED' && !isTerminalStepState(s.state));
  if (active.some((s) => ACTIONABLE_STEP_STATES.includes(s.state))) return 'RUNNING';
  if (active.some((s) => s.state === 'BLOCKED')) return 'BLOCKED';
  if (active.length > 0) return 'WAITING';
  return 'RUNNING';
}
