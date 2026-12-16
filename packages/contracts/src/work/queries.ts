import { z } from 'zod';
import { zId } from '../validation/index.js';
import { ApprovalRecordView, FormDefinition, zSha256 } from './types.js';

/*
 * Work queries kept by the demo cut: what the execution workspace shows of a human task and its
 * approvals. Inbox, team queue, counts and notification queries are deferred (PRG-DEC-02).
 */

export const GetTaskDetailParams = z.strictObject({ stepId: zId('stp') });
export type GetTaskDetailParams = z.output<typeof GetTaskDetailParams>;

export const GetApprovalHistoryParams = z.union([
  z.strictObject({ stepId: zId('stp') }),
  z.strictObject({ runId: zId('run') }),
]);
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
  getApprovalHistory: {
    permission: 'execution.read',
    params: GetApprovalHistoryParams,
    result: GetApprovalHistoryResult,
  },
  getForm: { permission: 'execution.read', params: GetFormParams, result: GetFormResult },
} as const;
export type WorkQueryName = keyof typeof WORK_QUERIES;
