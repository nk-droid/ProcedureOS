import type { Instant } from '@procedureos/contracts';
import { describe, expect, it } from 'vitest';
import { blockReason, mergeBlockReasons, withoutCodes } from '../../src/blocks/reasons.js';
import { assessFreshness } from '../../src/checkpoint/freshness.js';
import { evaluateCompletion } from '../../src/completion/evaluate.js';
import { sequentialIdSource } from '../../src/env/env.js';
import { decisionApplication, evaluateDecision } from '../../src/decision/record.js';
import { materializeObligations } from '../../src/obligations/materialize.js';
import type { RuntimeIr, RuntimeNode } from '../../src/types/ir-view.js';
import type { ExecObligation, ExecState } from '../../src/types/state.js';
import { AT, evaluator, field, referenceIr, snapshot } from '../support/reference.js';
import { runRow, stepsOf } from '../support/state.js';

const ir = referenceIr();
const ids = sequentialIdSource({ epochMs: Date.parse(AT) });
const end = (id: string): RuntimeNode => {
  const found = ir.nodes.find((n) => n.id === id);
  if (found === undefined) throw new Error(`no node ${id}`);
  return found;
};

function containment(): ExecObligation {
  const evaluation = evaluateDecision(
    ir,
    {
      snapshot: snapshot({ applicableUnresolvedFinding: field(true) }),
      runInputs: {},
      evaluationTime: AT,
    },
    evaluator,
  );
  if (evaluation === null) throw new Error('reference IR has rules');
  const decision = decisionApplication(evaluation, 'dec_01JF0000000000000000000001', null);
  const [o] = materializeObligations(ir, [], decision, 1, AT, ids).obligations;
  if (o === undefined) throw new Error('containment not activated');
  return o;
}

const ENDS = ['enhanced', 'standard', 'review', 'held'];
const atEnhanced = (obligations: readonly ExecObligation[], at = 'enhanced'): ExecState => ({
  run: runRow(),
  steps: stepsOf(ir, {
    start: 'COMPLETED',
    triage: 'COMPLETED',
    route: 'COMPLETED',
    collectContainment: 'COMPLETED',
    qualityApproval: 'COMPLETED',
    ...Object.fromEntries(ENDS.map((id) => [id, id === at ? 'READY' : 'SKIPPED'] as const)),
  }),
  obligations,
  variables: {},
});

describe('completion evaluation (T10-013)', () => {
  it('blocks the end while an execution gate is ACTIVE (QLF-013)', () => {
    const o = containment();
    const result = evaluateCompletion(ir, atEnhanced([o]), end('enhanced'));
    expect(result).toMatchObject({
      ok: false,
      reasons: [
        {
          code: 'EVIDENCE_MISSING',
          nextAction: 'SUBMIT_EVIDENCE',
          messageKey: 'pos.runtime.block.evidenceMissing',
          refs: { obligationIds: [o.obligationId] },
        },
      ],
    });
  });

  it('completes on SUCCESS once satisfied, with exception when waived or at an EXCEPTION end', () => {
    const o = containment();
    expect(
      evaluateCompletion(ir, atEnhanced([{ ...o, status: 'SATISFIED' }]), end('enhanced')),
    ).toEqual({ ok: true, state: 'COMPLETED', outcome: 'SUCCESS', anyWaived: false });
    expect(
      evaluateCompletion(ir, atEnhanced([{ ...o, status: 'WAIVED' }]), end('enhanced')),
    ).toEqual({
      ok: true,
      state: 'COMPLETED_WITH_EXCEPTION',
      outcome: 'EXCEPTION',
      anyWaived: true,
    });
    expect(evaluateCompletion(ir, atEnhanced([], 'held'), end('held'))).toMatchObject({
      ok: true,
      state: 'COMPLETED_WITH_EXCEPTION',
    });
  });

  it('blocks on a live step elsewhere and on an obligation under review', () => {
    const o = containment();
    const state = atEnhanced([{ ...o, status: 'REQUIRES_REVIEW' }]);
    const live = {
      ...state,
      steps: state.steps.map((s) => (s.nodeId === 'held' ? { ...s, state: 'READY' as const } : s)),
    };
    const result = evaluateCompletion(ir, live, end('enhanced'));
    expect(result.ok ? [] : result.reasons.map((r) => r.code)).toEqual([
      'PREREQUISITE_INCOMPLETE',
      'OBLIGATION_REQUIRES_REVIEW',
    ]);
  });

  it('needs the QC handoff of a qualification condition when the IR asks for it', () => {
    const strict: RuntimeIr = {
      ...ir,
      completion: { ...ir.completion, requireLinkedOngoingConditions: true },
    };
    const condition: ExecObligation = { ...containment(), lifecycle: 'QUALIFICATION_CONDITION' };
    const missing = evaluateCompletion(strict, atEnhanced([condition]), end('enhanced'));
    expect(missing.ok ? [] : missing.reasons.map((r) => r.code)).toEqual([
      'PREREQUISITE_INCOMPLETE',
    ]);
    const tracked = { ...condition, trackedOnQualification: true };
    expect(evaluateCompletion(strict, atEnhanced([tracked]), end('enhanced'))).toMatchObject({
      ok: true,
      state: 'COMPLETED',
    });
    expect(tracked.status).toBe('ACTIVE');
  });

  it('requires the final decision acknowledgment when the IR asks for it', () => {
    const strict: RuntimeIr = {
      ...ir,
      completion: { ...ir.completion, requireFinalDecisionAcknowledgment: true },
    };
    const result = evaluateCompletion(strict, atEnhanced([], 'standard'), end('standard'));
    expect(result.ok ? [] : result.reasons.map((r) => r.code)).toEqual(['EXTERNAL_PENDING']);
  });
});

describe('block reasons (T10-013)', () => {
  it('keeps one reason per code and drops cleared codes', () => {
    const merged = mergeBlockReasons(
      [blockReason('CONTEXT_STALE'), blockReason('HOLD_ACTIVE')],
      [blockReason('CONTEXT_STALE', { responsibleRoleKey: 'quality' })],
    );
    expect(merged.map((r) => [r.code, r.responsibleRoleKey])).toEqual([
      ['CONTEXT_STALE', 'quality'],
      ['HOLD_ACTIVE', undefined],
    ]);
    expect(withoutCodes(merged, ['CONTEXT_STALE']).map((r) => r.code)).toEqual(['HOLD_ACTIVE']);
  });
});

describe('freshness assessment (T10-013)', () => {
  const policy = { contextMaxAgeSeconds: 900 };
  const checked = (at: string) => {
    const base = snapshot();
    return { ...base, sources: base.sources.map((s) => ({ ...s, checkedAt: at as Instant })) };
  };
  const plus = (seconds: number) =>
    new Date(Date.parse(AT) + seconds * 1000).toISOString() as Instant;

  it('is fresh at exactly the tolerance and stale one second later', () => {
    expect(assessFreshness(checked(AT), policy, plus(900))).toMatchObject({
      freshnessOk: true,
      coverageOk: true,
      blockCodes: [],
      toleranceSeconds: 900,
      oldestSourceCheckedAt: AT,
    });
    expect(assessFreshness(checked(AT), policy, plus(901)).blockCodes).toEqual(['CONTEXT_STALE']);
  });

  it('flags incomplete coverage, conflicts and a missing snapshot', () => {
    const partial = snapshot({}, 'PARTIAL');
    const withTime = { ...partial, sources: partial.sources.map((s) => ({ ...s, checkedAt: AT })) };
    expect(assessFreshness(withTime, policy, AT).blockCodes).toEqual(['CONTEXT_INCOMPLETE']);
    const conflicted = checked(AT);
    const facts = {
      qualityContext: {
        ...conflicted.facts['qualityContext'],
        fields: { scopeResolved: field(null, { valueState: 'NULL_CONFLICT' }) },
      },
    } as unknown as typeof conflicted.facts;
    expect(assessFreshness({ ...conflicted, facts }, policy, AT).blockCodes).toEqual([
      'CONTEXT_CONFLICT',
    ]);
    expect(assessFreshness(null, policy, AT)).toMatchObject({
      freshnessOk: false,
      blockCodes: ['CONTEXT_INCOMPLETE'],
    });
  });
});
