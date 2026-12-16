import { describe, expect, it } from 'vitest';
import { reduce } from '../../src/reducer.js';
import { typeRunInputs } from '../../src/run-inputs.js';
import type { RuntimeIr } from '../../src/types/ir-view.js';
import { Harness } from '../support/harness.js';
import { field, referenceIr } from '../support/reference.js';

const ADVERSE = { applicableUnresolvedFinding: field(true) };
const eventTypes = (h: Harness) => h.events.map((e) => e.type);

describe('reducer flows in memory (T10-014)', () => {
  it('F-NORMAL: a verified ordinary context runs STANDARD to COMPLETED in one reduction', () => {
    const h = new Harness();
    expect(h.state.run.state).toBe('READY');
    const result = h.decide();
    expect(result.ok).toBe(true);
    expect(h.state.run).toMatchObject({
      state: 'COMPLETED',
      terminal: { outcome: 'SUCCESS' },
      takenRoutes: { route: { route: 'STANDARD' } },
      revisions: { execution: 2, decision: 1, obligation: 0 },
    });
    expect(h.states()).toEqual({
      start: 'COMPLETED',
      triage: 'COMPLETED',
      route: 'COMPLETED',
      collectContainment: 'SKIPPED',
      qualityApproval: 'SKIPPED',
      enhanced: 'SKIPPED',
      standard: 'COMPLETED',
      held: 'SKIPPED',
      review: 'SKIPPED',
    });
    expect(h.step('route').outcome).toBe('STANDARD');
    expect(h.step('collectContainment').skipReason).toMatchObject({ kind: 'BRANCH_NOT_TAKEN' });
    expect(h.state.obligations).toEqual([]);
    expect(eventTypes(h)).toContain('ExecutionCompleted');
    expect(h.events.at(-2)).toMatchObject({
      type: 'ExecutionStateChanged',
      data: { from: 'READY', to: 'COMPLETED' },
    });
  });

  it('F-ADVERSE: containment gates the ENHANCED route until evidence and approval', () => {
    const h = new Harness();
    h.decide(ADVERSE);
    expect(h.state.run.state).toBe('RUNNING');
    expect(h.obligation('containment')).toMatchObject({
      status: 'ACTIVE',
      nodeId: 'collectContainment',
    });
    expect(h.step('collectContainment').state).toBe('READY');
    expect(h.effects).toContainEqual({
      kind: 'ACTIVATE_HUMAN_STEP',
      stepId: h.step('collectContainment').stepId,
    });
    expect(h.states()).toMatchObject({ standard: 'SKIPPED', review: 'SKIPPED', held: 'LOCKED' });

    // Approving ahead of containment: the open gate upstream is named (SEQ-07).
    expect(h.approve('qualityApproval')).toMatchObject({
      ok: false,
      rejection: { code: 'OBLIGATION_UNSATISFIED', obligationKeys: ['containment'] },
    });
    h.activate('collectContainment');
    expect(h.step('collectContainment')).toMatchObject({ state: 'ASSIGNED', revision: 3 });
    const noEvidence = h.complete('collectContainment');
    expect(noEvidence).toMatchObject({ ok: false, rejection: { code: 'EVIDENCE_NOT_ACCEPTED' } });

    expect(h.complete('collectContainment', [h.evidenceFor('containment')]).ok).toBe(true);
    expect(h.obligation('containment')).toMatchObject({
      status: 'SATISFIED',
      satisfied: { by: { evidenceAssessmentIds: ['eva_01JF0000000000000000000001'] } },
    });
    expect(h.state.run.revisions.obligation).toBe(2);
    expect(h.step('qualityApproval').state).toBe('READY');

    h.activate('qualityApproval');
    expect(h.step('qualityApproval').state).toBe('WAITING_APPROVAL');
    const stale = { ...h.clearance(h.step('qualityApproval').stepId), decisionRevision: 0 };
    expect(h.approve('qualityApproval', 'APPROVE', stale)).toMatchObject({
      ok: false,
      rejection: { code: 'DECISION_SUPERSEDED' },
    });
    expect(h.approve('qualityApproval').ok).toBe(true);
    expect(h.state.run).toMatchObject({ state: 'COMPLETED', terminal: { outcome: 'SUCCESS' } });
    expect(h.states()).toMatchObject({ enhanced: 'COMPLETED', held: 'SKIPPED' });
    expect(h.effects.filter((e) => e.kind === 'CLOSE_HUMAN_STEP')).toHaveLength(2);
  });

  it('F-ADVERSE: an approval REJECT ends on the exception path', () => {
    const h = new Harness();
    h.decide(ADVERSE);
    h.activate('collectContainment');
    h.complete('collectContainment', [h.evidenceFor('containment')]);
    h.activate('qualityApproval');
    h.approve('qualityApproval', 'REJECT');
    expect(h.step('held')).toMatchObject({ state: 'COMPLETED', exceptionPath: true });
    expect(h.state.run).toMatchObject({
      state: 'COMPLETED_WITH_EXCEPTION',
      terminal: { outcome: 'EXCEPTION' },
    });
  });

  it('F-UNKNOWN: an unresolved scope routes to CONTEXT_REVIEW', () => {
    // S05 marks the fact `unknown` when a required field is; `scopeResolved: false` routes alike.
    const h = new Harness();
    h.decide({
      scopeResolved: field(null),
      state: field('unknown', { valueState: 'SYSTEM' }),
    });
    expect(h.state.run.takenRoutes['route']?.route).toBe('CONTEXT_REVIEW');
    expect(h.state.run.state).toBe('COMPLETED_WITH_EXCEPTION');
    expect(h.states()).toMatchObject({ review: 'COMPLETED', collectContainment: 'SKIPPED' });
  });

  it('keeps a compatible satisfaction across a revalidation and flags route drift', () => {
    const h = new Harness();
    h.decide(ADVERSE);
    h.activate('collectContainment');
    h.complete('collectContainment', [h.evidenceFor('containment')]);
    h.decide(ADVERSE, 'CONTROLLED_APPROVAL');
    expect(h.obligation('containment').status).toBe('SATISFIED');
    expect(h.state.run.blockReasons).toEqual([]);
    expect(eventTypes(h)).toContain('DecisionSuperseded');

    h.decide({}, 'CONTROLLED_APPROVAL');
    expect(h.state.run.state).toBe('BLOCKED');
    expect(h.state.run.blockReasons).toMatchObject([
      { code: 'PREREQUISITE_INCOMPLETE', refs: { stepIds: [h.step('route').stepId] } },
    ]);
    expect(h.obligation('containment')).toMatchObject({
      status: 'SATISFIED',
      activationState: 'NOT_ACTIVATED_BY_CURRENT_DECISION',
    });
  });

  it('completes with exception when a waivable obligation is waived', () => {
    const base = referenceIr();
    const ir: RuntimeIr = {
      ...base,
      obligations: base.obligations.map((o) => ({ ...o, waivable: true })),
    };
    const h = new Harness(ir);
    h.decide(ADVERSE);
    h.activate('collectContainment');
    const waived = h.send({
      kind: 'OBLIGATIONS_WAIVED',
      obligationIds: [h.obligation('containment').obligationId],
      waiverId: 'wvr_01JF0000000000000000000001',
    });
    expect(waived.ok).toBe(true);
    expect(h.step('collectContainment')).toMatchObject({ state: 'WAIVED', outcome: 'COMPLETED' });
    h.activate('qualityApproval');
    h.approve('qualityApproval');
    expect(h.state.run.state).toBe('COMPLETED_WITH_EXCEPTION');
  });

  it('refuses to waive a non-waivable obligation', () => {
    const h = new Harness();
    h.decide(ADVERSE);
    const result = h.send({
      kind: 'OBLIGATIONS_WAIVED',
      obligationIds: [h.obligation('containment').obligationId],
      waiverId: 'wvr_01JF0000000000000000000001',
    });
    expect(result).toMatchObject({ ok: false, rejection: { code: 'WAIVER_NOT_PERMITTED' } });
  });

  it('blocks a step nobody can take and resumes it when S11 finds an assignee', () => {
    const h = new Harness();
    h.decide(ADVERSE);
    const stepId = h.step('collectContainment').stepId;
    h.send({
      kind: 'HUMAN_ACTIVATION',
      stepId,
      result: { status: 'NO_ELIGIBLE_ASSIGNEE', assignmentIds: [] },
    });
    expect(h.step('collectContainment')).toMatchObject({
      state: 'BLOCKED',
      blockReasons: [{ code: 'PREREQUISITE_INCOMPLETE', resumeState: 'READY' }],
    });
    expect(h.state.run.state).toBe('BLOCKED');
    h.send({
      kind: 'STEP_BLOCK_CLEARED',
      stepId,
      code: 'PREREQUISITE_INCOMPLETE',
      activation: { status: 'ASSIGNED', assignmentIds: ['asg_01JF0000000000000000000002'] },
    });
    expect(h.step('collectContainment').state).toBe('ASSIGNED');
    expect(h.state.run.state).toBe('RUNNING');
  });

  it('holds a run blocked by its first checkpoint in BLOCKED until a decision applies', () => {
    const h = new Harness();
    h.send({
      kind: 'RUN_BLOCKED',
      reasons: [
        {
          code: 'CONTEXT_STALE',
          messageKey: 'pos.runtime.block.contextStale',
          nextAction: 'REFRESH_CONTEXT',
          refs: {},
        },
      ],
    });
    expect(h.state.run.state).toBe('BLOCKED');
    expect(h.states()['start']).toBe('LOCKED');
    h.decide();
    expect(h.state.run).toMatchObject({ state: 'COMPLETED', blockReasons: [] });
  });

  it('starts a procedure without decision rules on its first clear checkpoint', () => {
    const h = new Harness({ ...referenceIr(), rules: null });
    h.send({ kind: 'RUN_BLOCK_CLEARED', codes: ['CONTEXT_INCOMPLETE'] });
    expect(h.state.run).toMatchObject({ currentDecisionId: null });
    expect(h.state.run.state).not.toBe('READY');
    expect(h.states()['start']).not.toBe('LOCKED');
  });

  it('hands over to runtime.advance when the budget runs out', () => {
    const h = new Harness();
    h.maxAutoTransitions = 1;
    h.decide();
    expect(h.state.run).toMatchObject({ state: 'RUNNING', needsAdvance: true });
    expect(h.effects).toContainEqual({ kind: 'REQUEST_ADVANCE' });
    h.maxAutoTransitions = 200;
    h.send({ kind: 'ADVANCE' });
    expect(h.state.run).toMatchObject({ state: 'COMPLETED', needsAdvance: false });
  });

  it('ignores a duplicate decision and refuses input once terminal', () => {
    const h = new Harness();
    h.decide(ADVERSE);
    const decisionId = h.state.run.currentDecisionId;
    if (decisionId === null) throw new Error('no decision');
    const before = h.state;
    const again = reduce(
      h.ir,
      before,
      {
        kind: 'APPLY_DECISION',
        decision: {
          decisionId,
          route: 'ENHANCED',
          matchedRuleIds: [],
          permittedDispositions: [],
          activatedObligations: [],
          scopeVersionId: null,
          snapshotId: null,
        },
        checkpointKind: 'MANUAL_REFRESH',
      },
      h.env(),
    );
    expect(again.ok && again.state).toEqual(before);
    const done = new Harness();
    done.decide();
    expect(done.send({ kind: 'ADVANCE' })).toMatchObject({
      ok: false,
      rejection: { code: 'EXECUTION_NOT_ACTIONABLE' },
    });
  });
});

describe('run inputs (T10-018)', () => {
  it('types declared inputs and refuses undeclared, missing or mistyped ones', () => {
    const ir = referenceIr();
    expect(typeRunInputs(ir, { declaredCriticality: 'low', supplierId: 'SUP-1' })).toEqual({
      ok: true,
      values: {
        declaredCriticality: { t: 'enum', v: 'low' },
        supplierId: { t: 'string', v: 'SUP-1' },
      },
    });
    expect(typeRunInputs(ir, { declaredCriticality: 'huge', extra: 1 })).toEqual({
      ok: false,
      errors: [
        { name: 'extra', code: 'UNDECLARED' },
        { name: 'declaredCriticality', code: 'TYPE_MISMATCH' },
        { name: 'supplierId', code: 'REQUIRED' },
      ],
    });
  });
});
