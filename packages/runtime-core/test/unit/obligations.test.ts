import type { Instant } from '@procedureos/contracts';
import { describe, expect, it } from 'vitest';
import { sequentialIdSource } from '../../src/env/env.js';
import { decisionApplication, evaluateDecision } from '../../src/decision/record.js';
import { incompatibility } from '../../src/obligations/compatibility.js';
import { materializeObligations } from '../../src/obligations/materialize.js';
import { assertObligationTransition } from '../../src/obligations/transitions.js';
import type { DecisionApplication } from '../../src/types/inputs.js';
import type { DecisionId, ExecObligation } from '../../src/types/state.js';
import { AT, evaluator, field, referenceIr, snapshot } from '../support/reference.js';
import type { QualityFacts } from '../support/reference.js';

const ir = referenceIr();
const LATER = '2026-12-10T13:00:00.000Z' as Instant;
let n = 0;
const decisionFor = (
  facts: QualityFacts,
  scopeVersionId: string | null = null,
): DecisionApplication => {
  const evaluation = evaluateDecision(
    ir,
    { snapshot: snapshot(facts), runInputs: {}, evaluationTime: AT },
    evaluator,
  );
  if (evaluation === null) throw new Error('reference IR has rules');
  n += 1;
  return decisionApplication(
    evaluation,
    `dec_01JF${String(n).padStart(22, '0')}` as DecisionId,
    scopeVersionId,
  );
};
const ADVERSE: QualityFacts = { applicableUnresolvedFinding: field(true) };
const idSource = sequentialIdSource({ epochMs: Date.parse(AT) });
const ids = () => idSource;

function activated(): ExecObligation {
  const result = materializeObligations(ir, [], decisionFor(ADVERSE), 2, AT, ids());
  const [containment] = result.obligations;
  if (containment === undefined) throw new Error('containment not activated');
  return containment;
}

const satisfied = (o: ExecObligation, scopeVersionId: string | null = null): ExecObligation => ({
  ...o,
  status: 'SATISFIED',
  satisfied: {
    at: AT,
    decisionId: o.activatedByDecisionId,
    obligationRevision: 2,
    supportingFactsHash: o.activatingFacts.valuesHash,
    scopeVersionId,
    by: {},
  },
});

describe('obligation calculus (T10-007)', () => {
  it('activates containment on the ENHANCED route with its supporting facts', () => {
    const result = materializeObligations(ir, [], decisionFor(ADVERSE), 2, AT, ids());
    expect(result.created).toEqual(['containment']);
    expect(result.obligations[0]).toMatchObject({
      key: 'containment',
      instanceSeq: 1,
      status: 'ACTIVE',
      activationState: 'ACTIVATED_BY_CURRENT_DECISION',
      activatedObligationRevision: 2,
      activatingRuleId: 'applicableQualityRisk',
      lifecycle: 'EXECUTION_GATE',
      nodeId: 'collectContainment',
    });
    expect(materializeObligations(ir, [], decisionFor({}), 2, AT, ids()).obligations).toEqual([]);
  });

  it('keeps an obligation ACTIVE but not activated after adverse → normal (S10-AC-019)', () => {
    const before = activated();
    const normal = decisionFor({});
    const result = materializeObligations(ir, [before], normal, 3, LATER, ids());
    expect(result.obligations).toHaveLength(1);
    expect(result.obligations[0]).toMatchObject({
      obligationId: before.obligationId,
      status: 'ACTIVE',
      activationState: 'NOT_ACTIVATED_BY_CURRENT_DECISION',
      currentDecisionId: normal.decisionId,
      activatedByDecisionId: before.activatedByDecisionId,
    });
  });

  it('keeps a satisfaction on identical supporting facts and reviews it on changed ones (E21)', () => {
    const done = satisfied(activated());
    const same = materializeObligations(ir, [done], decisionFor(ADVERSE), 3, LATER, ids());
    expect(same.obligations[0]?.status).toBe('SATISFIED');
    expect(same.needsReview).toEqual([]);
    const changedFacts = decisionFor({
      applicableUnresolvedFinding: field(true, { objectKey: 'NCR-205' }),
      scopeResolved: field(true, { objectKey: 'NCR-205' }),
    });
    expect(incompatibility(done, changedFacts)).toBeNull();
    const rescoped = decisionFor(ADVERSE, 'qsc_01JF0000000000000000000002');
    const review = materializeObligations(ir, [done], rescoped, 3, LATER, ids());
    expect(review.needsReview).toEqual(['containment']);
    expect(review.obligations[0]).toMatchObject({
      status: 'REQUIRES_REVIEW',
      reviewRequired: { reason: 'SCOPE_CHANGED', priorSatisfied: done.satisfied },
    });
    const never = materializeObligations(
      ir,
      [{ ...done, reusePolicy: 'NEVER' }],
      decisionFor(ADVERSE),
      3,
      LATER,
      ids(),
    );
    expect(never.obligations[0]?.reviewRequired?.reason).toBe('REUSE_NEVER');
  });

  it('re-activates after RETIRED as a new instance with instance_seq + 1', () => {
    const retired: ExecObligation = { ...activated(), status: 'RETIRED' };
    const result = materializeObligations(ir, [retired], decisionFor(ADVERSE), 4, LATER, ids());
    expect(result.obligations.map((o) => [o.instanceSeq, o.status])).toEqual([
      [1, 'RETIRED'],
      [2, 'ACTIVE'],
    ]);
  });

  it('enforces the status machine: no BREACHED gate, no TRANSFERRED outside migration', () => {
    const gate = activated();
    expect(assertObligationTransition(gate, 'BREACHED', 'CONDITION_BREACHED')).toMatchObject({
      ok: false,
      code: 'PRECONDITION_FAILED',
    });
    const condition: ExecObligation = { ...gate, lifecycle: 'QUALIFICATION_CONDITION' };
    expect(assertObligationTransition(condition, 'BREACHED', 'CONDITION_BREACHED').ok).toBe(true);
    expect(assertObligationTransition(gate, 'TRANSFERRED', 'MIGRATION_APPLY').ok).toBe(false);
    expect(
      assertObligationTransition(gate, 'TRANSFERRED', 'MIGRATION_APPLY', { migration: true }).ok,
    ).toBe(true);
    expect(assertObligationTransition(gate, 'SATISFIED', 'WORK_SATISFIED').ok).toBe(true);
    // A qualification condition is tracked, not satisfied, by completing its work (S10-DR-049).
    expect(assertObligationTransition(condition, 'SATISFIED', 'WORK_SATISFIED').ok).toBe(false);
    expect(assertObligationTransition(gate, 'WAIVED', 'WAIVER_APPROVED')).toMatchObject({
      ok: false,
      code: 'WAIVER_NOT_PERMITTED',
    });
    expect(assertObligationTransition(gate, 'RETIRED', 'DISPOSITION_RETIRE').ok).toBe(false);
    const stale: ExecObligation = { ...gate, activationState: 'NOT_ACTIVATED_BY_CURRENT_DECISION' };
    expect(assertObligationTransition(stale, 'RETIRED', 'DISPOSITION_RETIRE').ok).toBe(true);
    expect(
      assertObligationTransition({ ...gate, status: 'WAIVED' }, 'ACTIVE', 'REOPEN_WORK').ok,
    ).toBe(false);
  });
});
