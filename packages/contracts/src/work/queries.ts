import { z } from 'zod';
import { ApprovalOutcome, StepState } from '../enums.js';
import { zId, zInstant, zSafeText } from '../validation/index.js';
import { ApprovalRecordView, FormDefinition, zSha256 } from './types.js';

/*
 * Work queries kept by the demo cut: what the execution workspace shows of a human task and its
 * approvals. Inbox, team queue, counts and notification queries are deferred (PRG-DEC-02).
 */

export const GetTaskDetailParams = z.strictObject({ stepId: zId('stp') });
export type GetTaskDetailParams = z.output<typeof GetTaskDetailParams>;

/** What a caller may do with the step, and the server's reason when it may not. */
export const TaskActionState = z.strictObject({
  allowed: z.boolean(),
  /** For example `NOT_ASSIGNEE`, `SOD_VIOLATION`, `ALREADY_DECIDED`, `STEP_CLOSED`. */
  reasonCode: z.string().min(1).max(64).optional(),
});
export type TaskActionState = z.output<typeof TaskActionState>;

export const TaskApprovalView = z.strictObject({
  mode: z.literal('SINGLE'),
  outcomes: z.array(ApprovalOutcome).min(1).max(3),
  commentRequiredFor: z.array(ApprovalOutcome).max(3),
  roleKey: z.string().min(1).max(64),
  resolved: z.boolean(),
  outcome: ApprovalOutcome.optional(),
});
export type TaskApprovalView = z.output<typeof TaskApprovalView>;

/**
 * `getTaskDetail` (S11 design §4.2): one human step as its participant sees it. The server decides
 * who may act (`actions`); `expected` holds the revisions a command must echo.
 */
export const TaskDetailView = z.strictObject({
  stepId: zId('stp'),
  runId: zId('run'),
  /** Technical: shown only under "Technical details". */
  nodeId: z.string().min(1).max(64),
  nodeType: z.enum(['human_task', 'approval', 'evidence_collection']),
  state: StepState,
  stepRevision: z.int().min(0),
  title: zSafeText(300),
  instructions: zSafeText(4000).optional(),
  dueAt: zInstant.optional(),
  form: z
    .strictObject({
      formId: zId('frm'),
      definitionHash: zSha256,
      definition: FormDefinition,
    })
    .optional(),
  actions: z.strictObject({ complete: TaskActionState, decide: TaskActionState }),
  /** Present for approval steps. */
  approval: TaskApprovalView.optional(),
  closedAt: zInstant.optional(),
  expected: z.strictObject({
    stepRevision: z.int().min(0),
    executionRevision: z.int().min(0),
    decisionRevision: z.int().min(0),
    obligationRevision: z.int().min(0),
    formDefinitionHash: zSha256.optional(),
  }),
});
export type TaskDetailView = z.output<typeof TaskDetailView>;

/** Exactly one of the two names what to show. */
export const GetApprovalHistoryParams = z
  .strictObject({ stepId: zId('stp').optional(), runId: zId('run').optional() })
  .refine(
    (params) => (params.stepId === undefined) !== (params.runId === undefined),
    'Provide exactly one of stepId or runId',
  );
export type GetApprovalHistoryParams = z.output<typeof GetApprovalHistoryParams>;

export const GetApprovalHistoryResult = z.strictObject({
  items: z.array(ApprovalRecordView).max(500),
});
export type GetApprovalHistoryResult = z.output<typeof GetApprovalHistoryResult>;

export const GetFormParams = z.union([
  z.strictObject({ formId: zId('frm') }),
  z.strictObject({ formKey: z.string().min(1).max(128), version: z.string().min(1).max(64) }),
]);
export type GetFormParams = z.output<typeof GetFormParams>;

export const GetFormResult = z.strictObject({
  formId: zId('frm'),
  definition: FormDefinition,
  definitionHash: zSha256,
});
export type GetFormResult = z.output<typeof GetFormResult>;

export const WORK_QUERIES = {
  getTaskDetail: {
    permission: 'execution.read',
    params: GetTaskDetailParams,
    result: TaskDetailView,
  },
  getApprovalHistory: {
    permission: 'execution.read',
    params: GetApprovalHistoryParams,
    result: GetApprovalHistoryResult,
  },
  getForm: { permission: 'execution.read', params: GetFormParams, result: GetFormResult },
} as const;
export type WorkQueryName = keyof typeof WORK_QUERIES;
