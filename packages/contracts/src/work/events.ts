import { z } from 'zod';
import { ApprovalOutcome } from '../enums.js';
import { defineEvent } from '../events.js';
import { zId, zInstant } from '../validation/index.js';
import { ASSIGNEE_KINDS, ASSIGNMENT_KINDS, ASSIGNMENT_SOURCES } from './enums.js';

/*
 * Events S11 produces (design §4.3). Payloads hold IDs, revisions, codes and outcomes only: never
 * a comment, a form value or a restricted label (S11-DR-066).
 */

const zRevision = z.int().min(0).max(Number.MAX_SAFE_INTEGER);
const zNode = z.string().min(1).max(64);
const zSlot = z.string().min(1).max(64);
const zAccount = z.string().min(1).max(128);

export const TaskAssigned = defineEvent({
  type: 'TaskAssigned',
  schemaVersion: 1,
  producer: 'S11',
  data: z.strictObject({
    runId: zId('run'),
    stepId: zId('stp'),
    nodeId: zNode,
    assignmentId: zId('asg'),
    kind: z.enum(ASSIGNMENT_KINDS),
    assigneeKind: z.enum(ASSIGNEE_KINDS),
    assigneeAccountId: zAccount.optional(),
    poolRoleKey: zNode.optional(),
    slotKey: zSlot,
    stageIndex: z.int().min(0),
    dueAt: zInstant.optional(),
    source: z.enum(ASSIGNMENT_SOURCES),
  }),
});

export const TaskReassigned = defineEvent({
  type: 'TaskReassigned',
  schemaVersion: 1,
  producer: 'S11',
  data: z.strictObject({
    runId: zId('run'),
    stepId: zId('stp'),
    assignmentId: zId('asg'),
    supersededAssignmentId: zId('asg'),
    fromAccountId: zAccount.optional(),
    toAccountId: zAccount.optional(),
    toPool: z.boolean(),
    source: z.enum(ASSIGNMENT_SOURCES),
    reasonCode: z.string().min(1).max(64),
  }),
});

export const ApprovalDecided = defineEvent({
  type: 'ApprovalDecided',
  schemaVersion: 1,
  producer: 'S11',
  data: z.strictObject({
    runId: zId('run'),
    stepId: zId('stp'),
    nodeId: zNode,
    approvalRecordId: zId('apr'),
    slotKey: zSlot,
    stageIndex: z.int().min(0),
    outcome: ApprovalOutcome,
    actorAccountId: zAccount,
    viaDelegationId: z.string().min(1).max(32).optional(),
    decisionId: zId('dec'),
    decisionRevision: zRevision,
    obligationRevision: zRevision,
    nodeResolved: z.boolean(),
    nodeOutcome: ApprovalOutcome.optional(),
    countedApprovalRecordIds: z.array(zId('apr')).max(100).optional(),
  }),
});

/** Every S11 event definition, for the composition root's event registry. */
export const WORK_EVENTS = [TaskAssigned, TaskReassigned, ApprovalDecided] as const;
