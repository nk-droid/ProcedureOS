import { describe, expect, it } from 'vitest';
import type { Instant } from '../time.js';
import { buildEventRegistry } from '../event-registry.js';
import {
  ApprovalDecided,
  ApprovalPolicy,
  AssignStepPayload,
  DecideApprovalPayload,
  MAX_APPROVAL_COMMENT_LENGTH,
  TaskAssigned,
  TaskReassigned,
  WORK_COMMANDS,
  WORK_EVENTS,
} from './index.js';

const STEP = 'stp_01JF0000000000000000000000';
const RUN = 'run_01JF0000000000000000000000';
const ASG = 'asg_01JF0000000000000000000000';

const expected = { stepRevision: 1, decisionRevision: 1, obligationRevision: 1 };

describe('work command payloads', () => {
  it('accepts a decision with the expected revisions', () => {
    expect(
      DecideApprovalPayload.safeParse({ stepId: STEP, outcome: 'APPROVE', expected }).success,
    ).toBe(true);
  });

  it('requires the expected revisions', () => {
    expect(DecideApprovalPayload.safeParse({ stepId: STEP, outcome: 'APPROVE' }).success).toBe(
      false,
    );
  });

  it('rejects client-supplied identity fields', () => {
    for (const field of ['tenantId', 'actorAccountId', 'accountId']) {
      const parsed = DecideApprovalPayload.safeParse({
        stepId: STEP,
        outcome: 'APPROVE',
        expected,
        [field]: 'x',
      });
      expect(parsed.success).toBe(false);
    }
    expect(
      AssignStepPayload.safeParse({
        stepId: STEP,
        target: { kind: 'POOL' },
        reason: 'cover',
        tenantId: 'x',
      }).success,
    ).toBe(false);
  });

  it('bounds the comment at 4,000 characters', () => {
    const base = { stepId: STEP, outcome: 'REJECT', expected };
    expect(
      DecideApprovalPayload.safeParse({
        ...base,
        comment: 'a'.repeat(MAX_APPROVAL_COMMENT_LENGTH),
      }).success,
    ).toBe(true);
    expect(
      DecideApprovalPayload.safeParse({
        ...base,
        comment: 'a'.repeat(MAX_APPROVAL_COMMENT_LENGTH + 1),
      }).success,
    ).toBe(false);
  });

  it('maps every command to a permission', () => {
    expect(WORK_COMMANDS.decideApproval.permission).toBe('approval.decide');
    expect(WORK_COMMANDS.assignStep.permission).toBe('execution.manage');
  });
});

describe('work events', () => {
  it('registers with the S11 producer', () => {
    expect(buildEventRegistry(WORK_EVENTS).size).toBe(3);
    for (const event of WORK_EVENTS) expect(event.producer).toBe('S11');
  });

  it('carries no comment or value fields (S11-DR-066)', () => {
    const forbidden = /comment|value|payload|label|reason(?!Code)|text/i;
    for (const event of [TaskAssigned, TaskReassigned, ApprovalDecided]) {
      const shape = (event.data as unknown as { shape: Record<string, unknown> }).shape;
      for (const key of Object.keys(shape))
        expect(key, `${event.type}.${key}`).not.toMatch(forbidden);
    }
  });

  it('accepts unknown additive fields on the consumer side', () => {
    const envelope = {
      eventId: 'obx_01JF0000000000000000000000',
      tenantId: 'tnt_01JF0000000000000000000000',
      aggregate: { type: 'assignment', id: ASG, revision: 1 },
      occurredAt: '2026-12-16T09:00:00.000Z' as Instant,
      correlationId: 'cor_01JF0000000000000000000000',
      causationId: null,
      dataOrigin: 'SYNTHETIC',
    } as const;
    const data = {
      runId: RUN,
      stepId: STEP,
      assignmentId: ASG,
      supersededAssignmentId: ASG,
      toPool: false,
      source: 'MANUAL' as const,
      reasonCode: 'MANAGER_REASSIGN',
    };
    const built = TaskReassigned.build({ ...envelope, data });
    expect(TaskReassigned.parse({ ...built, data: { ...built.data, extra: 1 } }).data).toEqual(
      data,
    );
    expect(() =>
      TaskReassigned.build({ ...envelope, data: { ...data, extra: 1 } as typeof data }),
    ).toThrow();
  });
});

describe('approval policy', () => {
  it('keeps the mode open for PARALLEL', () => {
    const slot = { slotKey: 's1', roleKey: 'financeApprover', mappingKey: 'finance', required: 1 };
    const policy = {
      mode: 'PARALLEL',
      outcomes: ['APPROVE', 'REJECT', 'REQUEST_CHANGES'],
      commentRequiredFor: ['REJECT'],
      slots: [slot, { ...slot, slotKey: 's2' }],
      distinctApprovers: true,
      vetoOnReject: true,
      requestChangesResolves: true,
      coversObligationKeys: [],
      forbidPerformersOf: [],
      sod: { requesterSelfApproval: 'forbidden', evidencePerformerSoleApproval: 'forbidden' },
      policyHash: `sha256:${'a'.repeat(64)}`,
    };
    expect(ApprovalPolicy.safeParse(policy).success).toBe(true);
  });
});
