import { z } from 'zod';
import { CANONICAL_JSON_MAX_DEPTH } from '../canonical-json.js';
import type { JsonValue } from '../canonical-json.js';
import { BlockReasonCode, ExecutionState, StepState } from '../enums.js';
import { zId, zJsonValue, zSafeText } from '../validation/index.js';
import { CheckpointOutcome, ObligationDispositionAction } from './enums.js';
import { ExecutionRevisions, zProcedureKey, zRuntimeHash, zRuntimeRouteValue } from './views.js';

/*
 * Payloads and results of the runtime commands (S10 design §4.1, IF-28/IF-29). Payloads are the
 * `payload` of the S02 command envelope and are strict: unknown keys fail `VALIDATION_FAILED`,
 * which also rejects client-supplied `tenantId` / `accountId` (identity comes from the FIT only).
 * Step revisions travel in the envelope's `expected` under `RUNTIME_AGGREGATES.step`; decision
 * and obligation revisions travel in `expectedRevisions`, because a lower value is
 * `DECISION_SUPERSEDED`, not `CONFLICT_STALE_REVISION` (S10-DR-063/064).
 */

/** Aggregate names runtime commands use in the envelope's `expected` (S02-DR-020). */
export const RUNTIME_AGGREGATES = {
  run: 'execution_run',
  step: 'step_execution',
} as const;

/** Most inputs one `startExecution` or `completeStep` carries. */
export const MAX_RUNTIME_INPUTS = 100;

/** Input and variable names (design §3.2). */
export const RUNTIME_INPUT_NAME_PATTERN = /^[a-z][a-zA-Z0-9_]{0,63}$/;

/** Identity fields a client must never supply, even as an input name (E24, S02). */
export const RESERVED_INPUT_NAMES = [
  'tenantId',
  'accountId',
  'installationId',
  'cloudId',
  'principal',
] as const;

function nonIntegerNumberPath(value: JsonValue, path: string, depth: number): string | null {
  if (depth > CANONICAL_JSON_MAX_DEPTH) return null;
  if (typeof value === 'number') return Number.isSafeInteger(value) ? null : path;
  if (Array.isArray(value)) {
    for (const [i, item] of value.entries()) {
      const found = nonIntegerNumberPath(item, `${path}[${String(i)}]`, depth + 1);
      if (found !== null) return found;
    }
    return null;
  }
  if (value !== null && typeof value === 'object') {
    for (const [key, item] of Object.entries(value)) {
      const found = nonIntegerNumberPath(item, `${path}.${key}`, depth + 1);
      if (found !== null) return found;
    }
  }
  return null;
}

/**
 * One input value as JSON. Decimals travel as strings (D-23): a number must be a safe integer.
 * The value is checked against the pinned IR input schema by the handler (S10-DR-001).
 */
export const zRuntimeInputValue = zJsonValue({ maxBytes: 16 * 1024 }).superRefine((value, ctx) => {
  const path = nonIntegerNumberPath(value, '', 0);
  if (path !== null) {
    ctx.addIssue({
      code: 'custom',
      message: `Decimal values must be strings (D-23)${path === '' ? '' : ` at ${path}`}`,
    });
  }
});

/** Named inputs: bounded, pattern-checked names, reserved identity names refused. */
export const RuntimeInputs = z
  .record(z.string().max(64).regex(RUNTIME_INPUT_NAME_PATTERN), zRuntimeInputValue)
  .superRefine((inputs, ctx) => {
    const names = Object.keys(inputs);
    if (names.length > MAX_RUNTIME_INPUTS) {
      ctx.addIssue({ code: 'custom', message: `At most ${String(MAX_RUNTIME_INPUTS)} inputs` });
    }
    for (const name of names) {
      if ((RESERVED_INPUT_NAMES as readonly string[]).includes(name)) {
        ctx.addIssue({
          code: 'custom',
          path: [name],
          message: 'Identity fields come from the request context, never the payload',
        });
      }
    }
  });
export type RuntimeInputs = z.output<typeof RuntimeInputs>;

/** Decision and obligation revisions a controlled command was decided against (S10-DR-063). */
export const ExpectedDecisionRevisions = z.strictObject({
  decisionRevision: z.number().int().min(0),
  obligationRevision: z.number().int().min(0),
});
export type ExpectedDecisionRevisions = z.output<typeof ExpectedDecisionRevisions>;

const zReason = zSafeText(2000, { min: 1 });

// ---- startExecution (S10-DR-001) ----

export const StartExecutionPayload = z.strictObject({
  procedureKey: zProcedureKey,
  inputs: RuntimeInputs,
  qualificationScopeVersionId: zId('qsc').optional(),
  linkedIssueRef: z
    .strictObject({
      issueId: z.string().min(1).max(64).regex(/^\d+$/),
    })
    .optional(),
  /** Demo namespace (`demo:<name>`), SYNTHETIC runs only (S10-DR-009). */
  namespace: z
    .string()
    .max(64)
    .regex(/^demo:[a-z0-9][a-z0-9-]{0,58}$/)
    .optional(),
});
export type StartExecutionPayload = z.output<typeof StartExecutionPayload>;

export const StartExecutionResult = z.strictObject({
  runId: zId('run'),
  state: ExecutionState,
  versionId: zId('pv'),
  artifactHash: zRuntimeHash,
  revisions: ExecutionRevisions,
  /** `true` when the `RUN_START` checkpoint did not finish (S10-DR-007). */
  pendingCheckpoint: z.boolean(),
});
export type StartExecutionResult = z.output<typeof StartExecutionResult>;

// ---- startStep / completeStep ----

/** `startStep`; the step revision goes in `expected` (`step_execution`). */
export const StartStepPayload = z.strictObject({ runId: zId('run'), stepId: zId('stp') });
export type StartStepPayload = z.output<typeof StartStepPayload>;

export const StartStepResult = z.strictObject({
  stepId: zId('stp'),
  state: StepState,
  assignmentId: zId('asg').optional(),
});
export type StartStepResult = z.output<typeof StartStepResult>;

/** AI-assisted provenance of human inputs (design §12 P12, INV-12). */
export const StepInputPrefill = z.strictObject({
  source: z.literal('AGENT_DRAFT'),
  agentDraftId: zId('agd'),
  fieldKeys: z.array(z.string().max(64).regex(RUNTIME_INPUT_NAME_PATTERN)).min(1).max(100),
});
export type StepInputPrefill = z.output<typeof StepInputPrefill>;

/**
 * `completeStep`; the step revision goes in `expected`. Controlled (decision-bound) steps are
 * completed through S11/S13, not here (E16).
 */
export const CompleteStepPayload = z.strictObject({
  runId: zId('run'),
  stepId: zId('stp'),
  inputs: RuntimeInputs.optional(),
  evidenceRefs: z.array(zId('evd')).max(50).optional(),
  outcome: zRuntimeRouteValue.optional(),
  expectedRevisions: ExpectedDecisionRevisions.optional(),
  prefill: StepInputPrefill.optional(),
});
export type CompleteStepPayload = z.output<typeof CompleteStepPayload>;

/** Result of `completeStep` and of the controlled step transitions (`StepTransitionResult`). */
export const StepTransitionResult = z.strictObject({
  stepId: zId('stp'),
  state: StepState,
  outcome: zRuntimeRouteValue.optional(),
  runState: ExecutionState,
  revisions: ExecutionRevisions,
});
export type StepTransitionResult = z.output<typeof StepTransitionResult>;
export const CompleteStepResult = StepTransitionResult;
export type CompleteStepResult = StepTransitionResult;

// ---- pause / resume / cancel (RUN-010; S10-DR-091/092) ----

export const PauseExecutionPayload = z.strictObject({ runId: zId('run'), reason: zReason });
export type PauseExecutionPayload = z.output<typeof PauseExecutionPayload>;

/** A run paused by a `PAUSE_PENDING_REVIEW` disposition names the disposition it resumes from. */
export const ResumeExecutionPayload = z.strictObject({
  runId: zId('run'),
  reason: zReason,
  dispositionId: zId('cdp').optional(),
});
export type ResumeExecutionPayload = z.output<typeof ResumeExecutionPayload>;

export const CancelExecutionPayload = z.strictObject({ runId: zId('run'), reason: zReason });
export type CancelExecutionPayload = z.output<typeof CancelExecutionPayload>;

export const ExecutionStateResult = z.strictObject({
  state: ExecutionState,
  revision: z.number().int().min(1),
});
export type ExecutionStateResult = z.output<typeof ExecutionStateResult>;

// ---- checkpoints (IF-29) ----

/** `refreshExecutionContext` (`MANUAL_REFRESH`). */
export const RefreshExecutionContextPayload = z.strictObject({ runId: zId('run') });
export type RefreshExecutionContextPayload = z.output<typeof RefreshExecutionContextPayload>;

/** A checkpoint's outcome (design §4.6). */
export const CheckpointResult = z.strictObject({
  checkpointId: zId('chk'),
  outcome: CheckpointOutcome,
  decisionId: zId('dec').optional(),
  decisionRevision: z.number().int().min(0),
  obligationRevision: z.number().int().min(0),
  freshnessOk: z.boolean(),
  coverageOk: z.boolean(),
  blockCodes: z.array(BlockReasonCode).max(BlockReasonCode.options.length),
});
export type CheckpointResult = z.output<typeof CheckpointResult>;

/** `evaluateQualificationObligations` (execution mode; sandbox evaluation is S09's). */
export const EvaluateQualificationObligationsPayload = z.strictObject({ runId: zId('run') });
export type EvaluateQualificationObligationsPayload = z.output<
  typeof EvaluateQualificationObligationsPayload
>;

export const EvaluateQualificationObligationsResult = z.strictObject({
  decisionId: zId('dec'),
  decisionRevision: z.number().int().min(1),
  obligationRevision: z.number().int().min(1),
  route: zRuntimeRouteValue,
  outcome: z.enum(['REAFFIRMED', 'NEW_DECISION']),
});
export type EvaluateQualificationObligationsResult = z.output<
  typeof EvaluateQualificationObligationsResult
>;

// ---- recordObligationDisposition (S10-DR-044–046) ----

/** Shortest reason a `RETIRE` accepts (S10-DR-044). */
export const RETIRE_REASON_MIN_LENGTH = 20;

export const ObligationDispositionItem = z
  .strictObject({
    obligationId: zId('obl'),
    action: ObligationDispositionAction,
    reason: zReason,
  })
  .refine((item) => item.action !== 'RETIRE' || item.reason.length >= RETIRE_REASON_MIN_LENGTH, {
    error: `A RETIRE reason has at least ${String(RETIRE_REASON_MIN_LENGTH)} characters`,
    path: ['reason'],
  });
export type ObligationDispositionItem = z.output<typeof ObligationDispositionItem>;

export const RecordObligationDispositionPayload = z
  .strictObject({
    runId: zId('run'),
    expectedRevisions: ExpectedDecisionRevisions,
    items: z.array(ObligationDispositionItem).min(1).max(50),
  })
  .refine(
    (payload) =>
      new Set(payload.items.map((item) => item.obligationId)).size === payload.items.length,
    { error: 'An obligation appears once per request', path: ['items'] },
  );
export type RecordObligationDispositionPayload = z.output<
  typeof RecordObligationDispositionPayload
>;

export const RecordObligationDispositionResult = z.strictObject({
  obligationRevision: z.number().int().min(1),
  items: z
    .array(
      z.strictObject({
        obligationId: zId('obl'),
        status: z.string().min(1).max(32),
        stepId: zId('stp').optional(),
      }),
    )
    .max(50),
});
export type RecordObligationDispositionResult = z.output<typeof RecordObligationDispositionResult>;

/**
 * The runtime command catalog (design §4.1, R1 rows): name → permission and schemas. R2 commands
 * (`terminateExecution`, `recordDecisionOverride`, `prepareExecution`) and the service-action
 * commands (`retryStep`, `reconcileExecution`) are not published yet (PRG-DEC-02).
 */
export const RUNTIME_COMMANDS = {
  startExecution: {
    permission: 'execution.start',
    payload: StartExecutionPayload,
    result: StartExecutionResult,
  },
  startStep: { permission: 'execution.read', payload: StartStepPayload, result: StartStepResult },
  completeStep: {
    permission: 'execution.read',
    payload: CompleteStepPayload,
    result: CompleteStepResult,
  },
  pauseExecution: {
    permission: 'execution.manage',
    payload: PauseExecutionPayload,
    result: ExecutionStateResult,
  },
  resumeExecution: {
    permission: 'execution.manage',
    payload: ResumeExecutionPayload,
    result: ExecutionStateResult,
  },
  cancelExecution: {
    permission: 'execution.manage',
    payload: CancelExecutionPayload,
    result: ExecutionStateResult,
  },
  refreshExecutionContext: {
    permission: 'execution.read',
    payload: RefreshExecutionContextPayload,
    result: CheckpointResult,
  },
  evaluateQualificationObligations: {
    permission: 'execution.read',
    payload: EvaluateQualificationObligationsPayload,
    result: EvaluateQualificationObligationsResult,
  },
  /** `ACCEPT_PRIOR_SATISFACTION` and `RETIRE` items also need `obligation.dispose` (P6; interim `waiver.decide`). */
  recordObligationDisposition: {
    permission: 'execution.manage',
    payload: RecordObligationDispositionPayload,
    result: RecordObligationDispositionResult,
  },
} as const;
export type RuntimeCommandName = keyof typeof RUNTIME_COMMANDS;
