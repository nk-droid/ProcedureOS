import { z } from 'zod';
import { ApprovalOutcome } from '../enums.js';
import { zId, zSafeText } from '../validation/index.js';
import { EvidenceRef, MAX_APPROVAL_COMMENT_LENGTH } from './types.js';

/*
 * Work commands (S11 design §4.1, R1 rows that exist under the demo cut). Payloads are strict:
 * a client-supplied `tenantId` or `actorAccountId` fails `VALIDATION_FAILED` (identity comes from
 * the FIT only). `startStep`/`completeStep` belong to S10; S11 joins them through the gateway.
 */

/** Aggregate name `assignStep` uses in the envelope's `expected`. */
export const WORK_AGGREGATES = { assignment: 'assignment', step: 'step_execution' } as const;

const zRevision = z.int().min(0).max(Number.MAX_SAFE_INTEGER);

export const ASSIGN_REASON_MIN = 1;
export const zAssignReason = zSafeText(500, { min: ASSIGN_REASON_MIN });

export const AssignStepPayload = z.strictObject({
  stepId: zId('stp'),
  slotKey: z.string().min(1).max(64).optional(),
  target: z.discriminatedUnion('kind', [
    z.strictObject({ kind: z.literal('USER'), accountId: z.string().min(1).max(128) }),
    z.strictObject({ kind: z.literal('POOL') }),
  ]),
  reason: zAssignReason,
});
export type AssignStepPayload = z.output<typeof AssignStepPayload>;

export const AssignStepResult = z.strictObject({
  assignmentId: zId('asg'),
  supersededAssignmentId: zId('asg').optional(),
  revision: z.int().min(1),
});
export type AssignStepResult = z.output<typeof AssignStepResult>;

/** The revisions the decision was made against (S11-DR-025); all but `executionRevision` required. */
export const DecideApprovalExpected = z.strictObject({
  stepRevision: zRevision,
  executionRevision: zRevision.optional(),
  decisionRevision: zRevision,
  obligationRevision: zRevision,
});
export type DecideApprovalExpected = z.output<typeof DecideApprovalExpected>;

export const DecideApprovalPayload = z.strictObject({
  stepId: zId('stp'),
  outcome: ApprovalOutcome,
  comment: zSafeText(MAX_APPROVAL_COMMENT_LENGTH, { min: 1 }).optional(),
  evidenceRefs: z.array(EvidenceRef).max(50).optional(),
  expected: DecideApprovalExpected,
});
export type DecideApprovalPayload = z.output<typeof DecideApprovalPayload>;

export const DecideApprovalResult = z.strictObject({
  approvalRecordId: zId('apr'),
  nodeResolved: z.boolean(),
  nodeOutcome: ApprovalOutcome.optional(),
  pendingSlots: z.array(z.string().min(1).max(64)).max(50),
  revisions: z.strictObject({
    step: zRevision,
    execution: zRevision,
    decision: zRevision,
    obligation: zRevision,
  }),
});
export type DecideApprovalResult = z.output<typeof DecideApprovalResult>;

/** Rejection codes `decideApproval` can return beyond the kernel's (S11-DR-025). */
export const DECIDE_APPROVAL_ERRORS = [
  'FORBIDDEN',
  'SOD_VIOLATION',
  'DELEGATION_INVALID',
  'STEP_NOT_ACTIONABLE',
  'ALREADY_DECIDED',
  'OUTCOME_NOT_PERMITTED',
  'COMMENT_REQUIRED',
  'EVIDENCE_REF_INVALID',
  'CONFLICT_STALE_REVISION',
  'DECISION_SUPERSEDED',
] as const;

/** Command catalog: name to permission and schemas (R1 rows kept under PRG-DEC-02). */
export const WORK_COMMANDS = {
  assignStep: {
    permission: 'execution.manage',
    payload: AssignStepPayload,
    result: AssignStepResult,
  },
  decideApproval: {
    permission: 'approval.decide',
    payload: DecideApprovalPayload,
    result: DecideApprovalResult,
  },
} as const;
export type WorkCommandName = keyof typeof WORK_COMMANDS;
