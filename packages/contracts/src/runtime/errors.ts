import type { ErrorCode } from '../errors.js';

/*
 * Runtime error vocabulary. Top-level codes live in the S00 catalog (`../errors.ts`); S10 adds the
 * rejection order of S10-DR-064 and its detail codes (`fieldErrors[].code`, `CUSTOM:<UPPER_SNAKE>`).
 */

/**
 * Rejection precedence for runtime commands (S10-DR-064), highest first. When several checks
 * fail, the command reports the first group's code; codes in one group are equivalent.
 */
export const RUNTIME_REJECTION_PRECEDENCE = [
  ['NOT_FOUND'],
  ['FORBIDDEN', 'SOD_VIOLATION', 'DELEGATION_INVALID'],
  ['EXECUTION_NOT_ACTIONABLE', 'STEP_NOT_ACTIONABLE'],
  ['DECISION_SUPERSEDED'],
  ['CONFLICT_STALE_REVISION'],
  ['CONTEXT_INCOMPLETE', 'CONTEXT_STALE', 'CONTEXT_CONFLICT', 'SCOPE_AMBIGUOUS'],
  ['HOLD_ACTIVE'],
  ['OBLIGATION_UNSATISFIED', 'EVIDENCE_NOT_ACCEPTED'],
] as const satisfies readonly (readonly ErrorCode[])[];

export type RuntimeRejectionCode = (typeof RUNTIME_REJECTION_PRECEDENCE)[number][number];

/** Rank of `code` in {@link RUNTIME_REJECTION_PRECEDENCE}; codes outside it rank last. */
export function runtimeRejectionRank(code: ErrorCode): number {
  const index = RUNTIME_REJECTION_PRECEDENCE.findIndex((group) =>
    (group as readonly ErrorCode[]).includes(code),
  );
  return index === -1 ? RUNTIME_REJECTION_PRECEDENCE.length : index;
}

/** The code a command reports when `codes` all apply: the highest-precedence one. */
export function firstRuntimeRejection(codes: readonly ErrorCode[]): ErrorCode | undefined {
  let best: ErrorCode | undefined;
  for (const code of codes) {
    if (best === undefined || runtimeRejectionRank(code) < runtimeRejectionRank(best)) best = code;
  }
  return best;
}

/** Detail codes runtime commands put in `fieldErrors[].code` or `details.code`. */
export const RUNTIME_DETAIL_CODES = {
  /** `startExecution` named an input the pinned IR does not declare (S10-DR-001). */
  INPUT_UNDECLARED: 'CUSTOM:INPUT_UNDECLARED',
  /** A step command while the run is `PAUSED` (S10-DR-091). */
  EXECUTION_PAUSED: 'CUSTOM:EXECUTION_PAUSED',
  /** Interim detail of `PRECONDITION_FAILED` for execution-state rejections (P5). */
  EXECUTION_STATE: 'CUSTOM:EXECUTION_STATE',
  /** An agent principal attempted a runtime mutation (S10-DR-100, D-13). */
  AGENT_MUTATION_NOT_PERMITTED: 'CUSTOM:AGENT_MUTATION_NOT_PERMITTED',
  /** `completeStep` on a decision-bound step; S11/S13 complete it (E16). */
  CONTROLLED_STEP: 'CUSTOM:CONTROLLED_STEP',
  /** The loaded IR's hash differs from the pinned `artifact_hash` (S10-DR-004). */
  ARTIFACT_HASH_MISMATCH: 'CUSTOM:ARTIFACT_HASH_MISMATCH',
  /** A duplicate `completeStep` with a different input hash (S10-DR-085). */
  STEP_ALREADY_COMPLETED: 'CUSTOM:STEP_ALREADY_COMPLETED',
} as const;
export type RuntimeDetailCode = (typeof RUNTIME_DETAIL_CODES)[keyof typeof RUNTIME_DETAIL_CODES];
