import { NOW, uid } from '../../__tests__/harness.js';
import { RUN_ID, runView } from '../../executions/__tests__/data.js';

export { RUN_ID };
export const STEP_ID = uid('stp', '01JAPR1');

export function approvalRun(overrides: Record<string, unknown> = {}) {
  return runView({
    revisions: { execution: 5, context: 1, decision: 2, obligation: 3 },
    activeSteps: [
      {
        stepId: STEP_ID,
        nodeId: 'financeApproval',
        nodeType: 'approval',
        state: 'WAITING_APPROVAL',
        dueAt: NOW,
        blockReasons: [],
      },
    ],
    ...overrides,
  });
}

export function approvalTask(overrides: Record<string, unknown> = {}) {
  return {
    stepId: STEP_ID,
    runId: RUN_ID,
    nodeId: 'financeApproval',
    nodeType: 'approval',
    state: 'WAITING_APPROVAL',
    stepRevision: 6,
    title: 'Finance approval',
    actions: { complete: { allowed: false }, decide: { allowed: true } },
    approval: {
      mode: 'SINGLE',
      outcomes: ['APPROVE', 'REJECT', 'REQUEST_CHANGES'],
      commentRequiredFor: ['REJECT', 'REQUEST_CHANGES'],
      roleKey: 'financeApprover',
      resolved: false,
    },
    ...overrides,
  };
}

export const RECORD = {
  approvalRecordId: uid('apr', '01JAPR1'),
  slotKey: 'main',
  outcome: 'APPROVE',
  actorDisplay: 'Dana Whitfield',
  decidedAt: NOW,
  countState: 'COUNTED',
  decisionRevision: 2,
  commentVisible: true,
  comment: 'Budget confirmed.',
  evidenceRefs: [],
};

export const decideResult = {
  approvalRecordId: uid('apr', '01JAPR2'),
  nodeResolved: true,
  nodeOutcome: 'APPROVE',
  pendingSlots: [],
  revisions: { step: 7, execution: 6, decision: 2, obligation: 3 },
};
