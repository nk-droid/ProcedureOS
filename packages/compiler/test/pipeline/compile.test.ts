import { describe, expect, it } from 'vitest';
import { compile, optionsHash, type StageName } from '../../src/index.js';
import { codes, compileDoc, ENVIRONMENT, OPTIONS, procedure } from '../support.js';

type Item = Record<string, unknown>;
const steps = () => procedure()['steps'] as Item[];
const transitions = () => procedure()['transitions'] as Item[];

describe('compile pipeline (T06-017)', () => {
  it('compiles the reference procedure without diagnostics', () => {
    const stages: string[] = [];
    const output = compile({ text: JSON.stringify(procedure()) }, ENVIRONMENT, OPTIONS, {
      onStage: (stage: StageName, phase) => stages.push(`${stage}:${phase}`),
    });
    expect(output.diagnostics).toEqual([]);
    expect(output.status).toBe('SUCCEEDED');
    expect(output.hashes.sourceHash).toMatch(/^sha256:[0-9a-f]{64}$/);
    expect(output.optionsHash).toBe(optionsHash({ ...OPTIONS, features: [] }));
    expect(stages.filter((s) => s.endsWith(':start')).map((s) => s.split(':')[0])).toEqual([
      'parse',
      'schema',
      'normalize',
      'resolve',
      'typecheck',
      'cfg',
      'structure',
      'dataflow',
      'decisions',
      'policy',
      'context',
      'ir',
    ]);
    expect(output.analysisSummary.decisions).toEqual([
      { nodeId: 'triage', valuations: 4, exhaustive: true, opaque: false },
    ]);
  });

  it('applies normalization defaults (design §4.1.20)', () => {
    const model = compileDoc(procedure()).state.model;
    expect(model?.nodes.find((n) => n.id === 'triage')).toMatchObject({
      evaluate: 'conditions',
      evaluation: 'exclusive',
      controlled: false,
    });
    expect(model?.nodes.find((n) => n.id === 'route')).toMatchObject({
      evaluate: 'decisionRules',
      evaluation: null,
    });
    expect(model?.edges.map((e) => [e.id, e.priority])).toEqual([
      ['t01', 0],
      ['t02', 10],
      ['t03', 20],
      ['t04', 30],
      ['t05', 40],
      ['t06', 50],
      ['t07', 60],
    ]);
    expect(model?.requiredFacts).toEqual([
      'qualityContext.scopeResolved',
      'qualityContext.applicableUnresolvedFinding',
      'qualityContext.nonWaivableBlocker',
    ]);
    expect(model?.decisionRules?.routeClasses['HOLD']).toBe('HOLD');
  });

  it('still runs graph analyses on schema-valid subtrees (S06-DR-050)', () => {
    const broken = steps().map((step) => (step['id'] === 'held' ? { ...step, name: 42 } : step));
    const cyclic = transitions().map((edge) =>
      edge['id'] === 't06' ? { ...edge, to: 'triage' } : edge,
    );
    const output = compileDoc(procedure({ steps: broken, transitions: cyclic }));
    expect(output.status).toBe('FAILED');
    // The cycle through t06 also leaves "enhanced" unreachable.
    expect(codes(output)).toEqual([
      'NODE_UNREACHABLE',
      'INVALID_FIELD_TYPE',
      'CYCLE_WITHOUT_LOOP_POLICY',
    ]);
    const cycle = output.diagnostics.find((d) => d.code === 'CYCLE_WITHOUT_LOOP_POLICY');
    expect(cycle?.location.pointer).toBe('/transitions/1');
    expect(cycle?.location.range).not.toBeNull();
  });

  it('keeps source pointers for later stages after excluding invalid items', () => {
    const edges = [{ id: 't00', from: 'start' }, ...transitions()];
    const guards = edges.map((edge) =>
      edge['id'] === 't02' ? { ...edge, when: "inputs.declaredCriticality == 'severe'" } : edge,
    );
    const output = compileDoc(procedure({ transitions: guards }));
    expect(output.diagnostics.map((d) => [d.code, d.location.pointer])).toEqual([
      ['REQUIRED_FIELD_MISSING', '/transitions/0/to'],
      ['ENUM_LITERAL_INVALID', '/transitions/2/when'],
      ['ANALYSIS_SKIPPED', '/steps/1'],
    ]);
  });

  it('reports an otherwise-less rule set with schema and context diagnostics', () => {
    const block = procedure()['decisionRules'] as Item;
    const rest = Object.fromEntries(Object.entries(block).filter(([key]) => key !== 'otherwise'));
    const output = compileDoc(procedure({ decisionRules: rest }));
    expect(codes(output).sort()).toEqual(['REQUIRED_FIELD_MISSING', 'UNKNOWN_OUTCOME_UNHANDLED']);
  });

  it.each([
    ['empty steps', { steps: [] }],
    ['all subtrees invalid', { steps: 'none', transitions: 3 }],
  ])('skips graph analyses when nothing valid remains (%s)', (_name, overrides) => {
    const output = compileDoc(procedure(overrides));
    expect(output.status).toBe('FAILED');
    expect(codes(output)).toContain('ANALYSIS_SKIPPED');
    expect(output.analysisSummary.skipped).toEqual(['graph']);
  });

  it('stops after a fatal parse error', () => {
    const output = compile({ text: '{"schemaVersion": ' }, ENVIRONMENT, OPTIONS);
    expect(output.status).toBe('FAILED');
    expect(output.hashes.sourceHash).toBeNull();
    expect(output.diagnostics.every((d) => d.stage === 'PARSE')).toBe(true);
  });

  it('reports a new draft without steps instead of failing', () => {
    const output = compileDoc({ schemaVersion: '1.1', key: 'draft.new', steps: [] });
    const bare = compileDoc({ schemaVersion: '1.1', key: 'draft.new' });
    expect(output.status).toBe('FAILED');
    expect(bare.status).toBe('FAILED');
    expect(codes(bare)).toContain('REQUIRED_FIELD_MISSING');
    expect(bare.ir).toBeNull();
  });

  it('orders diagnostics identically across runs and source orderings', () => {
    const noisy = procedure({
      steps: [...steps(), { id: 'orphan', type: 'end', name: 'Orphan', outcome: 'failure' }],
      transitions: [
        ...transitions().map((edge) => (edge['id'] === 't05' ? { ...edge, to: 'ghost' } : edge)),
        { id: 't08', from: 'route', to: 'triage', on: 'ROUTE:LOOP' },
        { id: 't09', from: 'triage', to: 'held', when: 'qualityContext.missing == true' },
      ],
    });
    const runs = [1, 2, 3].map(() => JSON.stringify(compileDoc(noisy).diagnostics));
    expect(new Set(runs).size).toBe(1);
    const reversed = procedure({
      ...noisy,
      steps: [...(noisy['steps'] as Item[])].reverse(),
      transitions: [...(noisy['transitions'] as Item[])].reverse(),
    });
    // Pointers follow the source order, so compare the findings themselves.
    const strip = (output: ReturnType<typeof compileDoc>) =>
      output.diagnostics.map((d) => `${d.code} ${d.message}`).sort();
    expect(strip(compileDoc(reversed))).toEqual(strip(compileDoc(noisy)));
    expect(compileDoc(reversed).state.cfg?.order).toEqual(compileDoc(noisy).state.cfg?.order);
  });
});
