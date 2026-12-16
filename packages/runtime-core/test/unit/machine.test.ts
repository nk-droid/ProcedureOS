import {
  CANONICAL_ENUMS,
  EXECUTION_TERMINAL_STATES,
  RUNTIME_DETAIL_CODES,
  STEP_TERMINAL_STATES,
} from '@procedureos/contracts';
import type { ExecutionState, StepState } from '@procedureos/contracts';
import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import {
  EXECUTION_TRANSITIONS,
  GUARD_FACT_MISSING,
  STEP_TRANSITIONS,
  deriveExecutionState,
  resolveExecutionTransition,
  resolveStepTransition,
} from '../../src/index.js';
import type {
  ExecutionGuardFacts,
  ExecutionTrigger,
  StepGuardFacts,
  StepTrigger,
} from '../../src/index.js';

/** The design tables (S10 design §5.1, §5.2) as `id from trigger → to`. */
const EXECUTION_TABLE = [
  'E1 — START_EXECUTION → READY',
  'E2 READY CHECKPOINT_COMMITTED → DERIVED',
  'E3 READY CHECKPOINT_FAILED → BLOCKED',
  'E4 BLOCKED CHECKPOINT_COMMITTED|RUN_BLOCK_CLEARED → DERIVED',
  'E5 RUNNING|WAITING|BLOCKED STEP_CHANGED → DERIVED',
  'E6 READY|RUNNING|WAITING|BLOCKED PAUSE → PAUSED',
  'E7 PAUSED RESUME → DERIVED',
  'E8 DRAFT|READY|RUNNING|WAITING|BLOCKED|PAUSED CANCEL → CANCELLED',
  'E9 DRAFT|READY|RUNNING|WAITING|BLOCKED|PAUSED TERMINATE → TERMINATED',
  'E10 RUNNING|WAITING END_REACHED → COMPLETED',
  'E11 RUNNING|WAITING END_REACHED → COMPLETED_WITH_EXCEPTION',
  'E12 RUNNING|WAITING END_REACHED → FAILED',
  'E13 RUNNING|WAITING END_REACHED → BLOCKED',
  'E14 DRAFT START_FROM_DRAFT → READY',
  'E15 DRAFT DISCARD_DRAFT → CANCELLED',
];
const NON_TERMINAL_STEPS =
  'LOCKED|READY|ASSIGNED|IN_PROGRESS|WAITING_APPROVAL|WAITING_EXTERNAL|BLOCKED';
const STEP_TABLE = [
  'S1 — CREATE → LOCKED',
  'S2 LOCKED TOKEN_ARRIVED → READY',
  'S3 LOCKED DEAD_PATH → SKIPPED',
  'S4 READY ACTIVATED → ASSIGNED',
  'S5 READY ACTIVATED → WAITING_APPROVAL',
  'S6 READY|ASSIGNED START_STEP → IN_PROGRESS',
  'S7 ASSIGNED|IN_PROGRESS COMPLETE_STEP → COMPLETED',
  'S8 WAITING_APPROVAL APPROVAL_OUTCOME → COMPLETED',
  'S9 READY INTENT_RECORDED → WAITING_EXTERNAL',
  'S10 WAITING_EXTERNAL ACTION_SUCCEEDED → COMPLETED',
  'S11 WAITING_EXTERNAL ACTION_FAILED_PERMANENT → FAILED',
  'S12 WAITING_EXTERNAL ACTION_RETRYABLE → WAITING_EXTERNAL',
  'S13 READY|ASSIGNED|IN_PROGRESS|WAITING_APPROVAL SYSTEM_BLOCK → BLOCKED',
  'S14 BLOCKED BLOCK_CLEARED → RESUME',
  `S15 ${NON_TERMINAL_STEPS} ALL_OBLIGATIONS_WAIVED → WAIVED`,
  `S16 ${NON_TERMINAL_STEPS} CANCEL → CANCELLED`,
  'S17 READY AUTO_ADVANCE → COMPLETED',
  'S18 READY VALIDATION_FALSE → FAILED',
  'S19 COMPLETED|FAILED REWORK → UNCHANGED',
];

type ExecCase = {
  readonly from: ExecutionState | null;
  readonly trigger: ExecutionTrigger;
  readonly facts: ExecutionGuardFacts;
};
type ExecNegative = ExecCase & { readonly code: string };

const START: ExecutionGuardFacts = {
  authorized: true,
  inputsValid: true,
  eligibleVersion: true,
  startHoldActive: false,
};
const MANAGE = { authorized: true, reason: 'supplier audit in progress' };
const END_OK = { endOutcome: 'SUCCESS', completionSatisfied: true, anyWaived: false } as const;

const EXEC_CASES: Record<string, { pos: ExecCase; neg: readonly ExecNegative[] }> = {
  E1: {
    pos: { from: null, trigger: 'START_EXECUTION', facts: START },
    neg: [
      {
        from: null,
        trigger: 'START_EXECUTION',
        facts: { ...START, startHoldActive: true },
        code: 'HOLD_ACTIVE',
      },
      {
        from: null,
        trigger: 'START_EXECUTION',
        facts: { ...START, eligibleVersion: false },
        code: 'NO_ELIGIBLE_VERSION',
      },
      { from: 'READY', trigger: 'START_EXECUTION', facts: START, code: 'EXECUTION_NOT_ACTIONABLE' },
    ],
  },
  E2: {
    pos: { from: 'READY', trigger: 'CHECKPOINT_COMMITTED', facts: { runLevelBlock: false } },
    neg: [
      {
        from: 'READY',
        trigger: 'CHECKPOINT_COMMITTED',
        facts: { runLevelBlock: true },
        code: 'PRECONDITION_FAILED',
      },
      {
        from: 'RUNNING',
        trigger: 'CHECKPOINT_COMMITTED',
        facts: { runLevelBlock: false },
        code: 'EXECUTION_NOT_ACTIONABLE',
      },
    ],
  },
  E3: {
    pos: { from: 'READY', trigger: 'CHECKPOINT_FAILED', facts: {} },
    neg: [
      {
        from: 'RUNNING',
        trigger: 'CHECKPOINT_FAILED',
        facts: {},
        code: 'EXECUTION_NOT_ACTIONABLE',
      },
    ],
  },
  E4: {
    pos: { from: 'BLOCKED', trigger: 'RUN_BLOCK_CLEARED', facts: { runLevelBlock: false } },
    neg: [
      {
        from: 'BLOCKED',
        trigger: 'RUN_BLOCK_CLEARED',
        facts: { runLevelBlock: true },
        code: 'PRECONDITION_FAILED',
      },
      {
        from: 'PAUSED',
        trigger: 'RUN_BLOCK_CLEARED',
        facts: { runLevelBlock: false },
        code: 'EXECUTION_NOT_ACTIONABLE',
      },
    ],
  },
  E5: {
    pos: { from: 'WAITING', trigger: 'STEP_CHANGED', facts: {} },
    neg: [{ from: 'PAUSED', trigger: 'STEP_CHANGED', facts: {}, code: 'EXECUTION_NOT_ACTIONABLE' }],
  },
  E6: {
    pos: { from: 'RUNNING', trigger: 'PAUSE', facts: MANAGE },
    neg: [
      {
        from: 'RUNNING',
        trigger: 'PAUSE',
        facts: { ...MANAGE, authorized: false },
        code: 'FORBIDDEN',
      },
      { from: 'PAUSED', trigger: 'PAUSE', facts: MANAGE, code: 'EXECUTION_NOT_ACTIONABLE' },
    ],
  },
  E7: {
    pos: { from: 'PAUSED', trigger: 'RESUME', facts: { ...MANAGE, resumeJustified: true } },
    neg: [
      {
        from: 'PAUSED',
        trigger: 'RESUME',
        facts: { ...MANAGE, resumeJustified: false },
        code: 'PRECONDITION_FAILED',
      },
      {
        from: 'RUNNING',
        trigger: 'RESUME',
        facts: { ...MANAGE, resumeJustified: true },
        code: 'EXECUTION_NOT_ACTIONABLE',
      },
    ],
  },
  E8: {
    pos: { from: 'BLOCKED', trigger: 'CANCEL', facts: MANAGE },
    neg: [
      {
        from: 'BLOCKED',
        trigger: 'CANCEL',
        facts: { ...MANAGE, reason: '  ' },
        code: 'VALIDATION_FAILED',
      },
      { from: 'COMPLETED', trigger: 'CANCEL', facts: MANAGE, code: 'EXECUTION_NOT_ACTIONABLE' },
    ],
  },
  E9: {
    pos: {
      from: 'PAUSED',
      trigger: 'TERMINATE',
      facts: { authorized: true, reason: 'x'.repeat(20) },
    },
    neg: [
      {
        from: 'PAUSED',
        trigger: 'TERMINATE',
        facts: { authorized: true, reason: 'too short' },
        code: 'VALIDATION_FAILED',
      },
      {
        from: 'CANCELLED',
        trigger: 'TERMINATE',
        facts: { authorized: true, reason: 'x'.repeat(20) },
        code: 'EXECUTION_NOT_ACTIONABLE',
      },
    ],
  },
  E10: {
    pos: { from: 'RUNNING', trigger: 'END_REACHED', facts: END_OK },
    neg: [
      { from: 'BLOCKED', trigger: 'END_REACHED', facts: END_OK, code: 'EXECUTION_NOT_ACTIONABLE' },
    ],
  },
  E11: {
    pos: { from: 'WAITING', trigger: 'END_REACHED', facts: { ...END_OK, anyWaived: true } },
    neg: [
      {
        from: 'READY',
        trigger: 'END_REACHED',
        facts: { ...END_OK, anyWaived: true },
        code: 'EXECUTION_NOT_ACTIONABLE',
      },
    ],
  },
  E12: {
    pos: { from: 'RUNNING', trigger: 'END_REACHED', facts: { ...END_OK, endOutcome: 'FAILURE' } },
    neg: [
      {
        from: 'PAUSED',
        trigger: 'END_REACHED',
        facts: { ...END_OK, endOutcome: 'FAILURE' },
        code: 'EXECUTION_NOT_ACTIONABLE',
      },
    ],
  },
  E13: {
    pos: {
      from: 'RUNNING',
      trigger: 'END_REACHED',
      facts: { ...END_OK, completionSatisfied: false },
    },
    neg: [
      {
        from: 'COMPLETED',
        trigger: 'END_REACHED',
        facts: { ...END_OK, completionSatisfied: false },
        code: 'EXECUTION_NOT_ACTIONABLE',
      },
    ],
  },
  E14: {
    pos: { from: 'DRAFT', trigger: 'START_FROM_DRAFT', facts: START },
    neg: [
      {
        from: 'DRAFT',
        trigger: 'START_FROM_DRAFT',
        facts: { ...START, inputsValid: false },
        code: 'VALIDATION_FAILED',
      },
    ],
  },
  E15: {
    pos: { from: 'DRAFT', trigger: 'DISCARD_DRAFT', facts: { authorized: true } },
    neg: [
      {
        from: 'READY',
        trigger: 'DISCARD_DRAFT',
        facts: { authorized: true },
        code: 'EXECUTION_NOT_ACTIONABLE',
      },
    ],
  },
};

type StepCase = {
  readonly from: StepState | null;
  readonly trigger: StepTrigger;
  readonly facts: StepGuardFacts;
};
type StepNegative = StepCase & { readonly code: string; readonly detail?: string };

const RUN = { runState: 'RUNNING' } as const;
const COMPLETE: StepGuardFacts = {
  ...RUN,
  decisionBound: false,
  actor: { allowed: true },
  stepRevisionCurrent: true,
  inputsValid: true,
  holdsBlocking: false,
  evidence: 'SATISFIED',
};
const START_STEP: StepGuardFacts = {
  ...RUN,
  nodeType: 'human_task',
  actor: { allowed: true },
  stepRevisionCurrent: true,
};
const APPROVAL: StepGuardFacts = { ...RUN, approvalOutcome: 'APPROVE', clearanceCurrent: true };

const STEP_CASES: Record<string, { pos: StepCase; neg: readonly StepNegative[] }> = {
  S1: {
    pos: { from: null, trigger: 'CREATE', facts: {} },
    neg: [{ from: 'LOCKED', trigger: 'CREATE', facts: {}, code: 'STEP_NOT_ACTIONABLE' }],
  },
  S2: {
    pos: { from: 'LOCKED', trigger: 'TOKEN_ARRIVED', facts: { prerequisitesBlocking: false } },
    neg: [
      {
        from: 'LOCKED',
        trigger: 'TOKEN_ARRIVED',
        facts: { prerequisitesBlocking: true },
        code: 'PRECONDITION_FAILED',
      },
    ],
  },
  S3: {
    pos: {
      from: 'LOCKED',
      trigger: 'DEAD_PATH',
      facts: { unreachable: true, skipReason: { kind: 'BRANCH_NOT_TAKEN', route: 'STANDARD' } },
    },
    neg: [
      {
        from: 'LOCKED',
        trigger: 'DEAD_PATH',
        facts: { unreachable: true, skipReason: null },
        code: 'PRECONDITION_FAILED',
      },
      {
        from: 'READY',
        trigger: 'DEAD_PATH',
        facts: { unreachable: true, skipReason: { kind: 'BRANCH_NOT_TAKEN' } },
        code: 'STEP_NOT_ACTIONABLE',
      },
    ],
  },
  S4: {
    pos: {
      from: 'READY',
      trigger: 'ACTIVATED',
      facts: { nodeType: 'human_task', activation: 'ASSIGNED' },
    },
    neg: [
      {
        from: 'READY',
        trigger: 'ACTIVATED',
        facts: { nodeType: 'human_task', activation: 'NO_ELIGIBLE_ASSIGNEE' },
        code: 'PRECONDITION_FAILED',
      },
    ],
  },
  S5: {
    pos: {
      from: 'READY',
      trigger: 'ACTIVATED',
      facts: { nodeType: 'approval', activation: 'APPROVAL_OPEN' },
    },
    neg: [
      {
        from: 'READY',
        trigger: 'ACTIVATED',
        facts: { nodeType: 'approval', activation: 'NO_ELIGIBLE_ASSIGNEE' },
        code: 'PRECONDITION_FAILED',
      },
      {
        from: 'READY',
        trigger: 'ACTIVATED',
        facts: { nodeType: 'service_action', activation: 'APPROVAL_OPEN' },
        code: 'STEP_NOT_ACTIONABLE',
      },
    ],
  },
  S6: {
    pos: { from: 'ASSIGNED', trigger: 'START_STEP', facts: START_STEP },
    neg: [
      {
        from: 'ASSIGNED',
        trigger: 'START_STEP',
        facts: { ...START_STEP, actor: { allowed: false, code: 'SOD_VIOLATION' } },
        code: 'SOD_VIOLATION',
      },
      {
        from: 'ASSIGNED',
        trigger: 'START_STEP',
        facts: { ...START_STEP, runState: 'PAUSED' },
        code: 'STEP_NOT_ACTIONABLE',
        detail: RUNTIME_DETAIL_CODES.EXECUTION_PAUSED,
      },
      {
        from: 'ASSIGNED',
        trigger: 'START_STEP',
        facts: { ...START_STEP, runState: 'CANCELLED' },
        code: 'EXECUTION_NOT_ACTIONABLE',
      },
    ],
  },
  S7: {
    pos: { from: 'IN_PROGRESS', trigger: 'COMPLETE_STEP', facts: COMPLETE },
    neg: [
      // S10-AC-005: a LOCKED step cannot be completed.
      { from: 'LOCKED', trigger: 'COMPLETE_STEP', facts: COMPLETE, code: 'STEP_NOT_ACTIONABLE' },
      // S10-AC-007: evidence not yet accepted.
      {
        from: 'ASSIGNED',
        trigger: 'COMPLETE_STEP',
        facts: { ...COMPLETE, evidence: 'EVIDENCE_MISSING' },
        code: 'EVIDENCE_NOT_ACCEPTED',
      },
      {
        from: 'ASSIGNED',
        trigger: 'COMPLETE_STEP',
        facts: { ...COMPLETE, evidence: 'OBLIGATION_REQUIRES_REVIEW' },
        code: 'OBLIGATION_UNSATISFIED',
      },
      // S10-AC-006: missing required input / non-assignee.
      {
        from: 'ASSIGNED',
        trigger: 'COMPLETE_STEP',
        facts: { ...COMPLETE, inputsValid: false },
        code: 'VALIDATION_FAILED',
      },
      {
        from: 'ASSIGNED',
        trigger: 'COMPLETE_STEP',
        facts: { ...COMPLETE, actor: { allowed: false } },
        code: 'FORBIDDEN',
      },
      // E16: decision-bound steps complete through S11/S13.
      {
        from: 'ASSIGNED',
        trigger: 'COMPLETE_STEP',
        facts: { ...COMPLETE, decisionBound: true },
        code: 'STEP_NOT_ACTIONABLE',
        detail: RUNTIME_DETAIL_CODES.CONTROLLED_STEP,
      },
      {
        from: 'ASSIGNED',
        trigger: 'COMPLETE_STEP',
        facts: { ...COMPLETE, holdsBlocking: true },
        code: 'HOLD_ACTIVE',
      },
      // S10-DR-064: a stale revision outranks a hold and missing evidence.
      {
        from: 'ASSIGNED',
        trigger: 'COMPLETE_STEP',
        facts: {
          ...COMPLETE,
          stepRevisionCurrent: false,
          holdsBlocking: true,
          evidence: 'EVIDENCE_MISSING',
        },
        code: 'CONFLICT_STALE_REVISION',
      },
      {
        from: 'ASSIGNED',
        trigger: 'COMPLETE_STEP',
        facts: { ...COMPLETE, decisionRevisionsCurrent: false, stepRevisionCurrent: false },
        code: 'DECISION_SUPERSEDED',
      },
    ],
  },
  S8: {
    pos: { from: 'WAITING_APPROVAL', trigger: 'APPROVAL_OUTCOME', facts: APPROVAL },
    neg: [
      {
        from: 'WAITING_APPROVAL',
        trigger: 'APPROVAL_OUTCOME',
        facts: { ...APPROVAL, clearanceCurrent: false },
        code: 'DECISION_SUPERSEDED',
      },
      {
        from: 'WAITING_APPROVAL',
        trigger: 'APPROVAL_OUTCOME',
        facts: { ...APPROVAL, approvalOutcome: 'MAYBE' },
        code: 'VALIDATION_FAILED',
      },
    ],
  },
  S9: {
    pos: { from: 'READY', trigger: 'INTENT_RECORDED', facts: { nodeType: 'service_action' } },
    neg: [
      {
        from: 'READY',
        trigger: 'INTENT_RECORDED',
        facts: { nodeType: 'human_task' },
        code: 'STEP_NOT_ACTIONABLE',
      },
    ],
  },
  S10: {
    pos: { from: 'WAITING_EXTERNAL', trigger: 'ACTION_SUCCEEDED', facts: {} },
    neg: [{ from: 'READY', trigger: 'ACTION_SUCCEEDED', facts: {}, code: 'STEP_NOT_ACTIONABLE' }],
  },
  S11: {
    pos: { from: 'WAITING_EXTERNAL', trigger: 'ACTION_FAILED_PERMANENT', facts: {} },
    neg: [
      {
        from: 'IN_PROGRESS',
        trigger: 'ACTION_FAILED_PERMANENT',
        facts: {},
        code: 'STEP_NOT_ACTIONABLE',
      },
    ],
  },
  S12: {
    pos: {
      from: 'WAITING_EXTERNAL',
      trigger: 'ACTION_RETRYABLE',
      facts: { withinRetryBudget: true },
    },
    neg: [
      {
        from: 'WAITING_EXTERNAL',
        trigger: 'ACTION_RETRYABLE',
        facts: { withinRetryBudget: false },
        code: 'PRECONDITION_FAILED',
      },
    ],
  },
  S13: {
    pos: { from: 'IN_PROGRESS', trigger: 'SYSTEM_BLOCK', facts: { blockReasonCount: 1 } },
    neg: [
      {
        from: 'IN_PROGRESS',
        trigger: 'SYSTEM_BLOCK',
        facts: { blockReasonCount: 0 },
        code: 'PRECONDITION_FAILED',
      },
      {
        from: 'LOCKED',
        trigger: 'SYSTEM_BLOCK',
        facts: { blockReasonCount: 1 },
        code: 'STEP_NOT_ACTIONABLE',
      },
    ],
  },
  S14: {
    pos: {
      from: 'BLOCKED',
      trigger: 'BLOCK_CLEARED',
      facts: { resumeState: 'ASSIGNED', blockReasonCount: 0 },
    },
    neg: [
      {
        from: 'BLOCKED',
        trigger: 'BLOCK_CLEARED',
        facts: { resumeState: 'COMPLETED', blockReasonCount: 0 },
        code: 'PRECONDITION_FAILED',
      },
      {
        from: 'BLOCKED',
        trigger: 'BLOCK_CLEARED',
        facts: { resumeState: 'ASSIGNED', blockReasonCount: 1 },
        code: 'PRECONDITION_FAILED',
      },
    ],
  },
  S15: {
    pos: {
      from: 'ASSIGNED',
      trigger: 'ALL_OBLIGATIONS_WAIVED',
      facts: { linkedObligations: [{ status: 'WAIVED', waivable: true }] },
    },
    neg: [
      {
        from: 'ASSIGNED',
        trigger: 'ALL_OBLIGATIONS_WAIVED',
        facts: {
          linkedObligations: [
            { status: 'WAIVED', waivable: true },
            { status: 'ACTIVE', waivable: true },
          ],
        },
        code: 'WAIVER_NOT_PERMITTED',
      },
      {
        from: 'ASSIGNED',
        trigger: 'ALL_OBLIGATIONS_WAIVED',
        facts: { linkedObligations: [] },
        code: 'WAIVER_NOT_PERMITTED',
      },
      {
        from: 'ASSIGNED',
        trigger: 'ALL_OBLIGATIONS_WAIVED',
        facts: { linkedObligations: [{ status: 'WAIVED', waivable: false }] },
        code: 'WAIVER_NOT_PERMITTED',
      },
      {
        from: 'SKIPPED',
        trigger: 'ALL_OBLIGATIONS_WAIVED',
        facts: { linkedObligations: [{ status: 'WAIVED', waivable: true }] },
        code: 'STEP_NOT_ACTIONABLE',
      },
    ],
  },
  S16: {
    pos: { from: 'LOCKED', trigger: 'CANCEL', facts: {} },
    neg: [{ from: 'COMPLETED', trigger: 'CANCEL', facts: {}, code: 'STEP_NOT_ACTIONABLE' }],
  },
  S17: {
    pos: {
      from: 'READY',
      trigger: 'AUTO_ADVANCE',
      facts: { nodeType: 'decision', systemGuardsPass: true },
    },
    neg: [
      {
        from: 'READY',
        trigger: 'AUTO_ADVANCE',
        facts: { nodeType: 'human_task', systemGuardsPass: true },
        code: 'STEP_NOT_ACTIONABLE',
      },
    ],
  },
  S18: {
    pos: {
      from: 'READY',
      trigger: 'VALIDATION_FALSE',
      facts: { nodeType: 'validation', hasFailureEdge: true },
    },
    neg: [
      {
        from: 'READY',
        trigger: 'VALIDATION_FALSE',
        facts: { nodeType: 'validation', hasFailureEdge: false },
        code: 'PRECONDITION_FAILED',
      },
    ],
  },
  S19: {
    pos: { from: 'COMPLETED', trigger: 'REWORK', facts: {} },
    neg: [{ from: 'IN_PROGRESS', trigger: 'REWORK', facts: {}, code: 'STEP_NOT_ACTIONABLE' }],
  },
};

const fmt = (
  row: { id: string; from: readonly string[] | null; to: string },
  triggers: readonly string[],
) => `${row.id} ${row.from === null ? '—' : row.from.join('|')} ${triggers.join('|')} → ${row.to}`;

describe('execution transition table (S10 design §5.1, T10-005)', () => {
  it('equals the design table', () => {
    expect(EXECUTION_TRANSITIONS.map((r) => fmt(r, r.triggers))).toEqual(EXECUTION_TABLE);
  });

  it.each(EXECUTION_TRANSITIONS.map((r) => [r.id] as const))('%s: positive and negative', (id) => {
    const cases = EXEC_CASES[id];
    if (cases === undefined) throw new Error(`no cases for ${id}`);
    const pos = resolveExecutionTransition(cases.pos.from, cases.pos.trigger, cases.pos.facts);
    expect(pos.ok && pos.transition.id).toBe(id);
    expect(cases.neg.length).toBeGreaterThan(0);
    for (const neg of cases.neg) {
      const result = resolveExecutionTransition(neg.from, neg.trigger, neg.facts);
      expect(result.ok ? result.transition.id : result.code).toBe(neg.code);
    }
  });

  it('leaves no terminal state (INV-09)', () => {
    for (const row of EXECUTION_TRANSITIONS) {
      for (const terminal of EXECUTION_TERMINAL_STATES)
        expect(row.from ?? []).not.toContain(terminal);
    }
    const triggers = [...new Set(EXECUTION_TRANSITIONS.flatMap((r) => r.triggers))];
    for (const terminal of EXECUTION_TERMINAL_STATES) {
      for (const trigger of triggers) {
        expect(
          resolveExecutionTransition(terminal, trigger, { ...START, ...MANAGE, ...END_OK }),
        ).toMatchObject({
          ok: false,
          code: 'EXECUTION_NOT_ACTIONABLE',
        });
      }
    }
  });

  it('fails closed when a guard fact is missing', () => {
    expect(resolveExecutionTransition(null, 'START_EXECUTION', {})).toEqual({
      ok: false,
      code: 'INTERNAL_ERROR',
      detail: GUARD_FACT_MISSING,
    });
    expect(
      resolveExecutionTransition('RUNNING', 'END_REACHED', { endOutcome: 'SUCCESS' }),
    ).toMatchObject({ ok: false });
  });

  it('picks exactly one end transition for every end outcome', () => {
    fc.assert(
      fc.property(
        fc.constantFrom('SUCCESS', 'EXCEPTION', 'FAILURE'),
        fc.boolean(),
        fc.boolean(),
        (endOutcome, completionSatisfied, anyWaived) => {
          const facts = { endOutcome, completionSatisfied, anyWaived } as const;
          const passing = EXECUTION_TRANSITIONS.filter(
            (r) => r.triggers.includes('END_REACHED') && r.guard(facts).ok,
          );
          expect(passing).toHaveLength(1);
        },
      ),
    );
  });
});

describe('step transition table (S10 design §5.2, T10-005)', () => {
  it('equals the design table', () => {
    expect(STEP_TRANSITIONS.map((r) => fmt(r, [r.trigger]))).toEqual(STEP_TABLE);
  });

  it.each(STEP_TRANSITIONS.map((r) => [r.id] as const))('%s: positive and negative', (id) => {
    const cases = STEP_CASES[id];
    if (cases === undefined) throw new Error(`no cases for ${id}`);
    const pos = resolveStepTransition(cases.pos.from, cases.pos.trigger, cases.pos.facts);
    expect(pos.ok && pos.transition.id).toBe(id);
    expect(cases.neg.length).toBeGreaterThan(0);
    for (const neg of cases.neg) {
      const result = resolveStepTransition(neg.from, neg.trigger, neg.facts);
      expect(result).toMatchObject({
        ok: false,
        code: neg.code,
        ...(neg.detail === undefined ? {} : { detail: neg.detail }),
      });
    }
  });

  it('never leaves a terminal step state; rework only adds an attempt (S10-DR-011)', () => {
    const triggers = [...new Set(STEP_TRANSITIONS.map((r) => r.trigger))];
    for (const terminal of STEP_TERMINAL_STATES) {
      for (const trigger of triggers) {
        const result = resolveStepTransition(terminal, trigger, { ...COMPLETE, ...APPROVAL });
        const reworkable =
          trigger === 'REWORK' && (terminal === 'COMPLETED' || terminal === 'FAILED');
        expect(result.ok ? result.to : result.code).toBe(
          reworkable ? 'UNCHANGED' : 'STEP_NOT_ACTIONABLE',
        );
      }
    }
  });

  it('only dead-path elimination sets SKIPPED and only full waivers set WAIVED (S10-DR-013)', () => {
    expect(STEP_TRANSITIONS.filter((r) => r.to === 'SKIPPED').map((r) => r.trigger)).toEqual([
      'DEAD_PATH',
    ]);
    expect(STEP_TRANSITIONS.filter((r) => r.to === 'WAIVED').map((r) => r.trigger)).toEqual([
      'ALL_OBLIGATIONS_WAIVED',
    ]);
  });

  it('fails closed when a guard fact is missing', () => {
    const without = (key: keyof StepGuardFacts): StepGuardFacts =>
      Object.fromEntries(Object.entries(COMPLETE).filter(([k]) => k !== key));
    expect(resolveStepTransition('ASSIGNED', 'COMPLETE_STEP', without('runState'))).toEqual({
      ok: false,
      code: 'INTERNAL_ERROR',
      detail: GUARD_FACT_MISSING,
    });
    for (const key of [
      'actor',
      'stepRevisionCurrent',
      'inputsValid',
      'holdsBlocking',
      'evidence',
    ] as const) {
      expect(resolveStepTransition('ASSIGNED', 'COMPLETE_STEP', without(key))).toMatchObject({
        ok: false,
      });
    }
    expect(resolveStepTransition('READY', 'ACTIVATED', { activation: 'ASSIGNED' })).toEqual({
      ok: false,
      code: 'INTERNAL_ERROR',
      detail: GUARD_FACT_MISSING,
    });
  });
});

describe('deriveExecutionState (S10-DR-012)', () => {
  const run = (state: ExecutionState, blocked = false) => ({
    state,
    blockReasons: blocked
      ? [
          {
            code: 'CONTEXT_INCOMPLETE' as const,
            messageKey: 'pos.x',
            nextAction: 'REFRESH_CONTEXT' as const,
            refs: {},
          },
        ]
      : [],
  });
  const steps = (...states: StepState[]) => states.map((state) => ({ state }));

  it('keeps PAUSED over blocked steps and run-level blocks', () => {
    expect(deriveExecutionState(run('PAUSED', true), steps('BLOCKED', 'BLOCKED'))).toBe('PAUSED');
  });

  it('keeps READY until the first checkpoint and terminal states forever', () => {
    expect(deriveExecutionState(run('READY'), steps('READY'))).toBe('READY');
    expect(deriveExecutionState(run('COMPLETED', true), steps('READY'))).toBe('COMPLETED');
  });

  it('applies the precedence run block › actionable › blocked › waiting', () => {
    expect(deriveExecutionState(run('RUNNING', true), steps('IN_PROGRESS'))).toBe('BLOCKED');
    expect(deriveExecutionState(run('BLOCKED'), steps('BLOCKED', 'ASSIGNED'))).toBe('RUNNING');
    expect(deriveExecutionState(run('RUNNING'), steps('BLOCKED', 'WAITING_EXTERNAL'))).toBe(
      'BLOCKED',
    );
    expect(
      deriveExecutionState(run('RUNNING'), steps('WAITING_EXTERNAL', 'COMPLETED', 'LOCKED')),
    ).toBe('WAITING');
    expect(deriveExecutionState(run('WAITING'), steps('COMPLETED', 'SKIPPED', 'LOCKED'))).toBe(
      'RUNNING',
    );
  });

  it('always returns a valid state and never leaves PAUSED or a terminal state', () => {
    const nonDraft = CANONICAL_ENUMS.ExecutionState.filter((s) => s !== 'DRAFT');
    fc.assert(
      fc.property(
        fc.constantFrom(...nonDraft),
        fc.boolean(),
        fc.array(fc.constantFrom(...CANONICAL_ENUMS.StepState), { maxLength: 12 }),
        (state, blocked, stepStates) => {
          const derived = deriveExecutionState(run(state, blocked), steps(...stepStates));
          expect(CANONICAL_ENUMS.ExecutionState).toContain(derived);
          const sticky =
            state === 'PAUSED' || (EXECUTION_TERMINAL_STATES as readonly string[]).includes(state);
          expect(sticky ? derived === state : true).toBe(true);
        },
      ),
    );
  });
});
