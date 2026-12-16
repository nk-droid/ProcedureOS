import { describe, expect, it } from 'vitest';
import { adaptIr } from '../../src/ir/adapter.js';
import { ARTIFACT_HASH, rawReferenceIr, referenceIr } from '../support/reference.js';

type Item = Record<string, unknown>;

const mutate = (edit: (ir: Item) => void): Item => {
  const ir = rawReferenceIr();
  edit(ir);
  return ir;
};
const rules = (ir: Item) => (ir['decisionRules'] as Item)['rules'] as Item[];

describe('IR adapter (T10-008)', () => {
  it('adapts the compiled reference IR without issues', () => {
    const ir = referenceIr();
    expect(ir.procedureKey).toBe('manufacturing.scoped-supplier-qualification');
    expect(ir.artifactHash).toBe(ARTIFACT_HASH);
    expect(ir.entry).toBe('start');
    expect(ir.rules?.rules.map((r) => r.id)).toEqual([
      'unresolvedContext',
      'nonWaivableQualityBlock',
      'applicableQualityRisk',
      'verifiedOrdinaryContext',
    ]);
    expect(ir.rules?.evaluatedAt).toEqual(['route']);
    expect(ir.rules?.rules[2]?.onTrue).toEqual({
      route: 'ENHANCED',
      routeClass: 'PROCEED',
      permittedDispositions: ['QUALIFIED_WITH_RESTRICTIONS'],
      activate: ['containment'],
    });
    expect(ir.contextMaxAgeSeconds).toBe(120);
    const nodes = new Map(ir.nodes.map((n) => [n.id, n]));
    expect(nodes.get('route')?.decisionMode).toBe('DECISION_RULES');
    expect(nodes.get('triage')?.decisionMode).toBe('CONDITIONS');
    expect(nodes.get('qualityApproval')?.controlledAction).toBe('APPROVAL_DECISION');
    expect(nodes.get('enhanced')?.endOutcome).toBe('SUCCESS');
    expect(nodes.get('held')?.endOutcome).toBe('EXCEPTION');
    // Every SRS §8.5 obligation names a node of the IR.
    for (const o of ir.obligations) expect(nodes.has(o.nodeId ?? '')).toBe(true);
    expect(ir.obligations[0]).toMatchObject({
      key: 'containment',
      applicability: 'ACTIVATED_BY_RULE',
      lifecycle: 'EXECUTION_GATE',
      nodeId: 'collectContainment',
      reusePolicy: 'SAME_SUPPORTING_FACTS',
    });
  });

  it('fails closed on a rule missing its UNKNOWN outcome', () => {
    const ir = mutate((raw) => {
      const outcomes = rules(raw)[0]?.['outcomes'] as Item;
      delete outcomes['UNKNOWN'];
    });
    const result = adaptIr(ir, ARTIFACT_HASH);
    expect(result).toMatchObject({ ok: false, code: 'IR_INVALID' });
    expect(result.ok ? [] : result.issues.map((i) => i.path)).toContain(
      'decisionRules.rules.0.outcomes.UNKNOWN',
    );
  });

  it('accepts additive fields of a newer minor version and rejects unknown node types', () => {
    const additive = mutate((raw) => {
      raw['irVersion'] = '1.4.0';
      raw['futureField'] = { anything: true };
      (raw['nodes'] as Item[])[0]!['futureNodeField'] = 1;
    });
    expect(adaptIr(additive, ARTIFACT_HASH).ok).toBe(true);
    const unknownType = mutate((raw) => {
      (raw['nodes'] as Item[])[0]!['type'] = 'teleport';
    });
    expect(adaptIr(unknownType, ARTIFACT_HASH)).toMatchObject({ ok: false, code: 'IR_INVALID' });
    const major = mutate((raw) => {
      raw['irVersion'] = '2.0.0';
    });
    expect(adaptIr(major, ARTIFACT_HASH)).toMatchObject({ ok: false, code: 'IR_UNSUPPORTED' });
  });

  it('rejects constructs the R1 runtime does not execute, and dangling references', () => {
    const parallel = mutate((raw) => {
      (raw['graph'] as Item)['parallelRegions'] = [{ split: 'a', join: 'b' }];
    });
    expect(adaptIr(parallel, ARTIFACT_HASH)).toMatchObject({ ok: false, code: 'IR_UNSUPPORTED' });
    const dangling = mutate((raw) => {
      (raw['edges'] as Item[])[0]!['to'] = 'nowhere';
    });
    expect(adaptIr(dangling, ARTIFACT_HASH)).toMatchObject({ ok: false, code: 'IR_INVALID' });
    expect(adaptIr(null, ARTIFACT_HASH)).toMatchObject({ ok: false, code: 'IR_INVALID' });
  });
});
