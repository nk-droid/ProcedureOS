import type { ExecStep } from '../types/state.js';

/*
 * Tokens (T10-010, design §3.3 `token_key`). R1 runs one token through the graph: parallel
 * regions and loops are not executed (PRG-DEC-02), so every step carries `main`. A node has one
 * current step per token: the latest attempt that was not superseded.
 */
export const MAIN_TOKEN = 'main';

/** The current step of `nodeId` on `tokenKey`, or `undefined`. */
export function currentStep(
  steps: readonly ExecStep[],
  nodeId: string,
  tokenKey: string = MAIN_TOKEN,
): ExecStep | undefined {
  let found: ExecStep | undefined;
  for (const step of steps) {
    if (step.nodeId !== nodeId || step.tokenKey !== tokenKey) continue;
    if (step.supersededByStepId !== null) continue;
    if (found === undefined || step.attempt > found.attempt) found = step;
  }
  return found;
}

/** Deterministic processing order (design §5.5.1): `(token_key, node_id, attempt)`. */
export function byTokenAndNode(a: ExecStep, b: ExecStep): number {
  if (a.tokenKey !== b.tokenKey) return a.tokenKey < b.tokenKey ? -1 : 1;
  if (a.nodeId !== b.nodeId) return a.nodeId < b.nodeId ? -1 : 1;
  return a.attempt - b.attempt;
}
