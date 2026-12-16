import type {
  ControlledActionClearance,
  EvidenceGateResult,
  Instant,
  RuntimeCheckpointKind,
  RuntimeTypedValue,
} from '@procedureos/contracts';
import { decisionApplication, evaluateDecision } from '../../src/decision/record.js';
import { createRuntimeEnv, sequentialIdSource } from '../../src/env/env.js';
import { reduce, startExecution } from '../../src/reducer.js';
import type { Effect, ReduceResult, RuntimeEventDraft } from '../../src/types/effects.js';
import type { RuntimeEnv } from '../../src/types/env.js';
import type { CompleteStepGuards, RuntimeInput } from '../../src/types/inputs.js';
import type { RuntimeIr } from '../../src/types/ir-view.js';
import type { ExecObligation, ExecState, ExecStep } from '../../src/types/state.js';
import { AT, evaluator, referenceIr, snapshot } from './reference.js';
import type { QualityFacts } from './reference.js';

export const BY = { type: 'USER', accountId: 'acct-0001' } as const;

/**
 * Drives one run through the reducer in memory, the way the shell would: it keeps the state,
 * collects events and effects, and answers S11/S12 questions with fixed results.
 */
export class Harness {
  readonly ir: RuntimeIr;
  readonly ids = sequentialIdSource({ epochMs: Date.parse(AT) });
  readonly events: RuntimeEventDraft[] = [];
  readonly effects: Effect[] = [];
  state: ExecState;
  now: Instant = AT;
  maxAutoTransitions = 200;

  constructor(
    ir: RuntimeIr = referenceIr(),
    inputs: Readonly<Record<string, RuntimeTypedValue>> = {
      declaredCriticality: { t: 'enum', v: 'low' },
      supplierId: { t: 'string', v: 'SUP-1001' },
    },
  ) {
    this.ir = ir;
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
      this.env(),
    );
    if (!started.ok) throw new Error(`start refused: ${JSON.stringify(started.rejection)}`);
    this.state = started.state;
    this.events.push(...started.events);
  }

  env(): RuntimeEnv {
    return createRuntimeEnv({
      now: this.now,
      ids: this.ids,
      evaluator,
      maxAutoTransitions: this.maxAutoTransitions,
    });
  }

  send(input: RuntimeInput): ReduceResult {
    const result = reduce(this.ir, this.state, input, this.env());
    if (result.ok) {
      this.state = result.state;
      this.events.push(...result.events);
      this.effects.push(...result.effects);
    }
    return result;
  }

  /** Evaluates the rules over `facts` and applies the decision (a committed checkpoint). */
  decide(facts: QualityFacts = {}, kind: RuntimeCheckpointKind = 'RUN_START'): ReduceResult {
    const evaluation = evaluateDecision(
      this.ir,
      { snapshot: snapshot(facts), runInputs: {}, evaluationTime: this.now },
      evaluator,
    );
    if (evaluation === null) throw new Error('IR has no rules');
    const decision = decisionApplication(evaluation, this.ids.next('dec'), null);
    return this.send({ kind: 'APPLY_DECISION', decision, checkpointKind: kind });
  }

  step(nodeId: string): ExecStep {
    const found = this.state.steps.find((s) => s.nodeId === nodeId);
    if (found === undefined) throw new Error(`no step for ${nodeId}`);
    return found;
  }

  obligation(key: string): ExecObligation {
    const found = this.state.obligations.find((o) => o.key === key);
    if (found === undefined) throw new Error(`no obligation ${key}`);
    return found;
  }

  /** S11 answers an activation: approvals open, other human steps get an assignee. */
  activate(nodeId: string): ReduceResult {
    const step = this.step(nodeId);
    return this.send({
      kind: 'HUMAN_ACTIVATION',
      stepId: step.stepId,
      result: {
        status: step.nodeType === 'approval' ? 'APPROVAL_OPEN' : 'ASSIGNED',
        assignmentIds: ['asg_01JF0000000000000000000001'],
      },
    });
  }

  complete(
    nodeId: string,
    evidence: readonly EvidenceGateResult[] = [],
    outcome: string | null = null,
  ): ReduceResult {
    const step = this.step(nodeId);
    const guards: CompleteStepGuards = {
      actor: { allowed: true, policyVersionId: 'pol-1' },
      inputs: null,
      activeHoldCount: 0,
      holdsPermitEvidenceCollection: true,
      evidence,
      scopeVersionId: null,
    };
    return this.send({
      kind: 'COMPLETE_STEP',
      stepId: step.stepId,
      expectedStepRevision: step.revision,
      outcome,
      by: BY,
      outputs: {},
      inputHash: `sha256:${'d'.repeat(64)}` as never,
      guards,
    });
  }

  /** An accepted evidence result for `key` (S12 `EvidenceGate`). */
  evidenceFor(key: string): EvidenceGateResult {
    const o = this.obligation(key);
    return {
      obligationId: o.obligationId,
      outcome: 'SATISFIED',
      accepted: [
        {
          evidenceRecordId: 'evr_01JF0000000000000000000001',
          evidenceVersion: 1,
          assessmentId: 'eva_01JF0000000000000000000001',
          verificationMethod: 'HUMAN_ATTESTED',
          acceptedAt: this.now,
          decisionId: o.currentDecisionId,
          obligationRevision: this.state.run.revisions.obligation,
        },
      ],
      pending: [],
      evaluatedAt: this.now,
      reasons: [],
    };
  }

  clearance(stepId?: ExecStep['stepId']): ControlledActionClearance {
    const run = this.state.run;
    return {
      clearanceId: 'clr-1',
      runId: run.runId,
      ...(stepId === undefined ? {} : { stepId }),
      action: 'APPROVAL_DECISION',
      executionRevision: run.revisions.execution,
      decisionId: run.currentDecisionId ?? 'dec_none',
      decisionRevision: run.revisions.decision,
      obligationRevision: run.revisions.obligation,
      checkpointId: 'chk_01JF0000000000000000000001',
      checkedAt: this.now,
      route: run.takenRoutes['route']?.route ?? 'NONE',
      permittedDispositions: [],
      obligations: [],
      evaluatedAt: this.now,
    };
  }

  approve(
    nodeId: string,
    outcome: 'APPROVE' | 'REJECT' | 'REQUEST_CHANGES' = 'APPROVE',
    clearance = this.clearance(this.step(nodeId).stepId),
  ): ReduceResult {
    return this.send({
      kind: 'APPROVAL_OUTCOME',
      stepId: this.step(nodeId).stepId,
      outcome,
      approvalRecordIds: ['apr_01JF0000000000000000000001'],
      clearance,
      by: BY,
    });
  }

  states(): Record<string, string> {
    return Object.fromEntries(this.state.steps.map((s) => [s.nodeId, s.state]));
  }
}
