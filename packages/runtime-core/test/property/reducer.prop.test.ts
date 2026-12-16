import fc from 'fast-check';
import type { NodeType, RuntimeTypedValue } from '@procedureos/contracts';
import { describe, expect, it } from 'vitest';
import { createRuntimeEnv, sequentialIdSource } from '../../src/env/env.js';
import { deadNodes } from '../../src/graph/dead-path.js';
import { isTerminalExecutionState } from '../../src/machine/execution.js';
import { deriveExecutionState } from '../../src/machine/derive.js';
import { isTerminalStepState } from '../../src/machine/step.js';
import { isTerminalObligationStatus } from '../../src/obligations/transitions.js';
import { reduce, startExecution } from '../../src/reducer.js';
import type { ReduceResult } from '../../src/types/effects.js';
import type { RuntimeInput } from '../../src/types/inputs.js';
import type { RuntimeIr } from '../../src/types/ir-view.js';
import type { ExecState } from '../../src/types/state.js';
import { BY } from '../support/harness.js';
import { ROUTES, activation, buildIr, irShape } from '../support/generated.js';
import { AT, evaluator } from '../support/reference.js';

/*
 * The reducer's invariants over generated procedures and command sequences (T10-014, INV-03/06/
 * 07/08, S10-AC-037). `FC_NUM_RUNS=10000 pnpm --filter @procedureos/runtime-core test:property`
 * runs the acceptance size; the default keeps `pnpm test` fast.
 */

const NUM_RUNS = Number(process.env['FC_NUM_RUNS'] ?? 150);
const TIMEOUT_MS = Math.max(30_000, NUM_RUNS * 60);
const SYSTEM: readonly NodeType[] = ['start', 'decision', 'validation', 'end'];

const command = fc.record({
  kind: fc.nat(11),
  pick: fc.nat(50),
  flag: fc.boolean(),
  bits: fc.nat(255),
});
type Command = { kind: number; pick: number; flag: boolean; bits: number };

const scenario = fc.record({
  shape: irShape,
  flag: fc.constantFrom<boolean | null>(true, false, null),
  budget: fc.integer({ min: 1, max: 200 }),
  commands: fc.array(command, { maxLength: 30 }),
});

const nth = <T>(items: readonly T[], pick: number): T | undefined =>
  items.length === 0 ? undefined : items[pick % items.length];

/** Turns an abstract command into a concrete input against the current state. */
function concretize(
  ir: RuntimeIr,
  s: ExecState,
  c: Command,
  seq: number,
  last: RuntimeInput | null,
): RuntimeInput {
  const steps = (...states: string[]) => s.steps.filter((x) => states.includes(x.state));
  const step = (...states: string[]) => nth(steps(...states), c.pick);
  const actor = { allowed: c.bits % 7 !== 0, policyVersionId: 'pol' };
  switch (c.kind) {
    case 0: {
      const keys = ir.obligations.map((o) => o.key).filter((_, i) => (c.bits >> i) % 2 === 1);
      return {
        kind: 'APPLY_DECISION',
        decision: {
          decisionId: `dec_${String(c.flag && s.run.currentDecisionId !== null ? 0 : seq).padStart(26, '0')}`,
          route: nth(ROUTES, c.pick) ?? 'A',
          matchedRuleIds: [],
          permittedDispositions: [],
          activatedObligations: keys.map((k) => activation(ir, k)),
          scopeVersionId: null,
          snapshotId: null,
        },
        checkpointKind: 'MANUAL_REFRESH',
      };
    }
    case 1: {
      const target = step('READY');
      const status =
        (['ASSIGNED', 'POOL_OPEN', 'APPROVAL_OPEN', 'NO_ELIGIBLE_ASSIGNEE'] as const)[c.bits % 4] ??
        'ASSIGNED';
      return target === undefined
        ? { kind: 'ADVANCE' }
        : {
            kind: 'HUMAN_ACTIVATION',
            stepId: target.stepId,
            result: { status, assignmentIds: ['asg_1'] },
          };
    }
    case 2: {
      const target = step('READY', 'ASSIGNED');
      return target === undefined
        ? { kind: 'ADVANCE' }
        : {
            kind: 'START_STEP',
            stepId: target.stepId,
            expectedStepRevision: target.revision - (c.flag ? 0 : 1),
            actor,
            by: BY,
          };
    }
    case 3:
    case 4: {
      const target = step('ASSIGNED', 'IN_PROGRESS', 'WAITING_APPROVAL', 'READY');
      if (target === undefined) return { kind: 'ADVANCE' };
      const node = ir.nodes.find((n) => n.id === target.nodeId);
      const outcome = nth(node?.outcomes ?? [], c.bits) ?? null;
      const evidence = s.obligations
        .filter((o) => o.nodeId === target.nodeId && c.flag)
        .map((o) => ({
          obligationId: o.obligationId,
          outcome: 'SATISFIED' as const,
          accepted: [],
          pending: [],
          evaluatedAt: AT,
          reasons: [],
        }));
      return {
        kind: 'COMPLETE_STEP',
        stepId: target.stepId,
        expectedStepRevision: target.revision,
        outcome,
        by: BY,
        outputs: c.bits % 3 === 0 ? { note: { t: 'string', v: String(c.pick) } } : {},
        inputHash: `sha256:${'e'.repeat(64)}` as never,
        guards: {
          actor,
          inputs: null,
          activeHoldCount: c.bits % 11 === 0 ? 1 : 0,
          holdsPermitEvidenceCollection: c.flag,
          evidence,
          scopeVersionId: null,
        },
      };
    }
    case 5: {
      const target = step('WAITING_APPROVAL', 'READY', 'ASSIGNED');
      if (target === undefined || s.run.currentDecisionId === null) return { kind: 'ADVANCE' };
      return {
        kind: 'APPROVAL_OUTCOME',
        stepId: target.stepId,
        outcome: (['APPROVE', 'REJECT', 'REQUEST_CHANGES'] as const)[c.bits % 3] ?? 'APPROVE',
        approvalRecordIds: ['apr_1'],
        clearance: {
          clearanceId: 'clr',
          runId: s.run.runId,
          action: 'APPROVAL_DECISION',
          executionRevision: s.run.revisions.execution,
          decisionId: s.run.currentDecisionId,
          decisionRevision: s.run.revisions.decision - (c.flag ? 0 : 1),
          obligationRevision: s.run.revisions.obligation,
          checkpointId: 'chk_1',
          checkedAt: AT,
          route: 'A',
          permittedDispositions: [],
          obligations: [],
          evaluatedAt: AT,
        },
        by: BY,
      };
    }
    case 6: {
      const o = nth(s.obligations, c.pick);
      return o === undefined
        ? { kind: 'ADVANCE' }
        : { kind: 'OBLIGATIONS_WAIVED', obligationIds: [o.obligationId], waiverId: 'wvr_1' };
    }
    case 7: {
      const target = step('READY', 'ASSIGNED', 'IN_PROGRESS', 'WAITING_APPROVAL', 'BLOCKED');
      return target === undefined
        ? { kind: 'ADVANCE' }
        : {
            kind: 'STEP_BLOCKED',
            stepId: target.stepId,
            reason: {
              code: 'HOLD_ACTIVE',
              messageKey: 'pos.runtime.block.holdActive',
              nextAction: 'AWAIT_HOLD_RELEASE',
              refs: {},
            },
          };
    }
    case 8: {
      const target = step('BLOCKED');
      const code = nth(target?.blockReasons ?? [], c.pick)?.code ?? 'HOLD_ACTIVE';
      return target === undefined
        ? { kind: 'ADVANCE' }
        : {
            kind: 'STEP_BLOCK_CLEARED',
            stepId: target.stepId,
            code,
            activation: { status: 'ASSIGNED', assignmentIds: [] },
          };
    }
    case 9:
      return c.flag
        ? {
            kind: 'RUN_BLOCKED',
            reasons: [
              {
                code: 'CONTEXT_STALE',
                messageKey: 'pos.runtime.block.contextStale',
                nextAction: 'REFRESH_CONTEXT',
                refs: {},
              },
            ],
          }
        : { kind: 'RUN_BLOCK_CLEARED', codes: ['CONTEXT_STALE'] };
    case 10:
      return last ?? { kind: 'ADVANCE' };
    default:
      return { kind: 'ADVANCE' };
  }
}

const json = (v: unknown) => JSON.stringify(v);

/** Every invariant between one state and the next. */
function checkStep(
  ir: RuntimeIr,
  before: ExecState,
  result: ReduceResult,
  input: RuntimeInput,
): void {
  if (!result.ok) return;
  const after = result.state;
  const { run } = after;
  // Rows are never dropped; identities and activation facts never change.
  expect(after.steps.map((s) => s.stepId)).toEqual(before.steps.map((s) => s.stepId));
  for (const prior of before.obligations) {
    const next = after.obligations.find((o) => o.obligationId === prior.obligationId);
    expect(next).toBeDefined();
    if (next === undefined) continue;
    expect(
      json([next.activatedByDecisionId, next.activatingFacts, next.activatedObligationRevision]),
    ).toBe(
      json([prior.activatedByDecisionId, prior.activatingFacts, prior.activatedObligationRevision]),
    );
    if (isTerminalObligationStatus(prior.status)) expect(next.status).toBe(prior.status);
  }
  // Terminal steps stay as they ended; revisions only move forward, once per reduction.
  after.steps.forEach((step, i) => {
    const prior = before.steps[i];
    if (prior === undefined) return;
    if (isTerminalStepState(prior.state)) expect(json(step)).toBe(json(prior));
    expect(step.revision - prior.revision).toBeGreaterThanOrEqual(0);
    expect(step.revision - prior.revision).toBeLessThanOrEqual(1);
    if (step.state === 'SKIPPED') expect(step.skipReason).not.toBeNull();
  });
  const r0 = before.run.revisions;
  expect(run.revisions.decision).toBeGreaterThanOrEqual(r0.decision);
  expect(run.revisions.obligation).toBeGreaterThanOrEqual(r0.obligation);
  expect(run.revisions.obligation - r0.obligation).toBeLessThanOrEqual(1);
  expect(run.revisions.execution - r0.execution).toBe(json(before) === json(after) ? 0 : 1);
  // One token: at most one live step.
  const live = after.steps.filter((s) => s.state !== 'LOCKED' && !isTerminalStepState(s.state));
  expect(live.length).toBeLessThanOrEqual(1);
  // A skipped node is never reachable again; no locked node is left dead.
  const dead = deadNodes(ir, after.steps);
  if (!run.needsAdvance && run.blockReasons.length === 0 && run.state !== 'READY') {
    expect(dead.size).toBe(0);
  }
  if (isTerminalExecutionState(run.state)) {
    expect(run.terminal).not.toBeNull();
    expect(live).toEqual([]);
    // A success end needs every gate; an exception or failure end grants nothing and may leave
    // gates open.
    const endNodeId = after.steps.find((s) => s.stepId === run.terminal?.endStepId)?.nodeId;
    const end = ir.nodes.find((n) => n.id === endNodeId);
    if ((end?.endOutcome ?? 'SUCCESS') === 'SUCCESS') {
      const gates = after.obligations.filter((o) => o.lifecycle === 'EXECUTION_GATE');
      expect(gates.some((o) => o.status === 'ACTIVE' || o.status === 'REQUIRES_REVIEW')).toBe(
        false,
      );
    }
    const waived =
      after.obligations.some((o) => o.status === 'WAIVED') ||
      after.steps.some((s) => s.state === 'WAIVED');
    if (waived) expect(run.state).not.toBe('COMPLETED');
  } else {
    expect(run.terminal).toBeNull();
    if (run.state !== 'READY') expect(run.state).toBe(deriveExecutionState(run, after.steps));
    // Quiescent: no system step is left READY unless the budget ran out or the run is held.
    if (!run.needsAdvance && run.blockReasons.length === 0 && run.state !== 'READY') {
      expect(after.steps.filter((s) => s.state === 'READY' && SYSTEM.includes(s.nodeType))).toEqual(
        [],
      );
    }
  }
  if (result.effects.some((e) => e.kind === 'REQUEST_ADVANCE')) expect(run.needsAdvance).toBe(true);
  if (input.kind === 'ADVANCE' && !result.effects.some((e) => e.kind === 'REQUEST_ADVANCE')) {
    expect(run.needsAdvance).toBe(false);
  }
  for (const event of result.events) {
    if (event.type === 'StepStateChanged') expect(event.data.from).not.toBe(event.data.to);
    if (event.type === 'ExecutionCompleted') expect(isTerminalExecutionState(run.state)).toBe(true);
  }
}

describe('reducer invariants (T10-014)', () => {
  it(
    'holds every invariant over generated procedures and command sequences',
    () => {
      fc.assert(
        fc.property(scenario, ({ shape, flag, budget, commands }) => {
          const ir = buildIr(shape);
          const env = (seed: number) =>
            createRuntimeEnv({
              now: AT,
              ids: sequentialIdSource({ epochMs: Date.parse(AT), seed }),
              evaluator,
              maxAutoTransitions: budget,
            });
          const inputs: Record<string, RuntimeTypedValue> =
            flag === null ? {} : { flag: { t: 'boolean', v: flag } };
          const started = startExecution(
            ir,
            {
              runId: 'run_01JF0000000000000000000001',
              procedureId: 'prc_01JF0000000000000000000001',
              procedureVersionId: 'pv_01JF0000000000000000000001',
              versionLabel: '1.0.0',
              dataOrigin: 'SYNTHETIC',
              initiatedBy: BY,
              scopeVersionId: null,
              inputs,
              guards: {
                authorized: true,
                inputsValid: true,
                eligibleVersion: true,
                startHoldActive: false,
              },
            },
            env(0),
          );
          if (!started.ok) throw new Error('start refused');
          let state = started.state;
          let last: RuntimeInput | null = null;
          // The first command is always a decision, so most runs get going.
          const all: Command[] = [{ kind: 0, pick: 0, flag: false, bits: 255 }, ...commands];
          all.forEach((c, seq) => {
            const input = concretize(ir, state, c, seq + 1, last);
            const result = reduce(ir, state, input, env(seq + 1));
            // Deterministic: the same input and environment give the same result.
            expect(json(reduce(ir, state, input, env(seq + 1)))).toBe(json(result));
            checkStep(ir, state, result, input);
            if (result.ok) state = result.state;
            last = input;
          });
        }),
        { numRuns: NUM_RUNS },
      );
    },
    TIMEOUT_MS,
  );
});
