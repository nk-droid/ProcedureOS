import { describe, expect, it } from 'vitest';
import { xoshiro128 } from '../../src/index.js';
import { codes, compileDoc, procedure } from '../support.js';

type Item = Record<string, unknown>;

/** The reference procedure with the triage decision's branches replaced. */
function triage(evaluation: 'exclusive' | 'first_match', branches: Item[], inputs: Item = {}) {
  const base = procedure();
  const steps = (base['steps'] as Item[]).map((step) =>
    step['id'] === 'triage' ? { ...step, evaluation } : step,
  );
  const kept = (base['transitions'] as Item[]).filter((edge) => edge['from'] !== 'triage');
  const edges = branches.map((branch, i) => ({
    id: `b${String(i)}`,
    from: 'triage',
    to: 'route',
    ...branch,
  }));
  return procedure({
    steps,
    transitions: [...kept, ...edges],
    inputs: { ...(base['inputs'] as Item), ...inputs },
  });
}

const OVERLAPPING = [
  { when: "inputs.declaredCriticality in ['high', 'critical']" },
  { when: "inputs.declaredCriticality == 'critical'" },
  { when: "inputs.declaredCriticality == 'low'" },
];

describe('decision analyses (T06-021, S06-AC-014)', () => {
  it('reports overlapping exclusive guards with a counter-example', () => {
    const output = compileDoc(triage('exclusive', [...OVERLAPPING, { default: true }]));
    expect(
      output.diagnostics.map((d) => [d.code, d.params['counterExample'], d.params['branches']]),
    ).toEqual([['DECISION_OVERLAP', "inputs.declaredCriticality = 'critical'", '"b0" and "b1"']]);
    expect(output.diagnostics[0]?.related[0]?.message).toBe(
      "counter-example: inputs.declaredCriticality = 'critical'",
    );
  });

  it('reports a gap without a default, naming the counter-example', () => {
    const output = compileDoc(triage('exclusive', OVERLAPPING));
    expect(output.diagnostics.map((d) => [d.code, d.params['counterExample']])).toEqual([
      ['DECISION_INCOMPLETE', "inputs.declaredCriticality = 'medium'"],
      ['DECISION_OVERLAP', "inputs.declaredCriticality = 'critical'"],
    ]);
  });

  it('accepts the same guards under first_match with a default, warning about shadowing', () => {
    const output = compileDoc(triage('first_match', [...OVERLAPPING, { default: true }]));
    expect(output.status).toBe('SUCCEEDED');
    expect(output.diagnostics.map((d) => [d.code, d.params['edge']])).toEqual([
      ['DECISION_BRANCH_SHADOWED', 'b1'],
    ]);
  });

  it('treats a nullable boolean as three-valued: only TRUE matches', () => {
    const output = compileDoc(
      triage(
        'exclusive',
        [{ when: 'inputs.expedite == true' }, { when: 'inputs.expedite == false' }],
        {
          expedite: { type: 'nullable_boolean' },
        },
      ),
    );
    expect(output.diagnostics.map((d) => [d.code, d.params['counterExample']])).toEqual([
      ['DECISION_INCOMPLETE', 'inputs.expedite = null'],
    ]);
  });

  it('handles an enum with a single value and numeric boundaries', () => {
    const single = compileDoc(
      triage('exclusive', [{ when: "inputs.mode == 'only'" }], {
        mode: { type: 'enum', values: ['only'], required: true },
      }),
    );
    expect(single.diagnostics).toEqual([]);
    const numeric = compileDoc(
      triage('exclusive', [{ when: 'inputs.score >= 10' }, { when: 'inputs.score < 10' }], {
        score: { type: 'decimal', required: true },
      }),
    );
    expect(numeric.diagnostics).toEqual([]);
    const gap = compileDoc(
      triage('exclusive', [{ when: 'inputs.score > 10' }, { when: 'inputs.score < 10' }], {
        score: { type: 'decimal', required: true },
      }),
    );
    expect(gap.diagnostics.map((d) => [d.code, d.params['counterExample']])).toEqual([
      ['DECISION_INCOMPLETE', 'inputs.score = 10'],
    ]);
  });

  it('is inconclusive for opaque guards such as matches and requires a default (S06-DR-039)', () => {
    const branches = [
      { when: "inputs.supplierId matches '^S-'" },
      { when: "inputs.declaredCriticality == 'low'" },
    ];
    const withoutDefault = compileDoc(triage('first_match', branches));
    expect(codes(withoutDefault)).toEqual([
      'DECISION_INCOMPLETE',
      'DECISION_ANALYSIS_INCONCLUSIVE',
    ]);
    expect(withoutDefault.diagnostics[1]?.params['analysis']).toBe('OPAQUE');
    const withDefault = compileDoc(triage('first_match', [...branches, { default: true }]));
    expect(codes(withDefault)).toEqual(['DECISION_ANALYSIS_INCONCLUSIVE']);
  });

  it('samples more than 4,096 valuations deterministically and marks the result inconclusive', () => {
    const flags = Object.fromEntries(
      Array.from({ length: 8 }, (_, i) => [`f${String(i)}`, { type: 'nullable_boolean' }]),
    );
    const guard = Array.from({ length: 8 }, (_, i) => `inputs.f${String(i)} == true`).join(' and ');
    const document = triage('first_match', [{ when: guard }, { default: true }], flags);
    const first = compileDoc(document);
    expect(codes(first)).toEqual(['DECISION_ANALYSIS_INCONCLUSIVE']);
    expect(first.diagnostics[0]?.params['analysis']).toBe('SAMPLED');
    expect(first.analysisSummary.decisions).toEqual([
      { nodeId: 'triage', valuations: 4_096, exhaustive: false, opaque: false },
    ]);
    expect(compileDoc(document).diagnostics).toEqual(first.diagnostics);
  });

  it('implements xoshiro128** (reference vector)', () => {
    const next = xoshiro128('sha256:00000001000000020000000300000004');
    expect([next(), next(), next()]).toEqual([11_520, 0, 5_927_040]);
  });
});
