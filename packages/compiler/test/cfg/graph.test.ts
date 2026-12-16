import { describe, expect, it } from 'vitest';
import { EXIT } from '../../src/index.js';
import { codes, compileDoc, procedure } from '../support.js';

type Item = Record<string, unknown>;
const steps = () => procedure()['steps'] as Item[];
const transitions = () => procedure()['transitions'] as Item[];
const retarget = (id: string, to: string) =>
  transitions().map((edge) => (edge['id'] === id ? { ...edge, to } : edge));

describe('control-flow graph (T06-019)', () => {
  it('computes dominators, postdominators, order and reachability', () => {
    const cfg = compileDoc(procedure()).state.cfg;
    expect(cfg?.entry).toBe('start');
    expect(cfg?.structureValid).toBe(true);
    expect(cfg?.idom.get('route')).toBe('triage');
    expect(cfg?.idom.get('held')).toBe('route');
    expect(cfg?.dominates('start', 'standard')).toBe(true);
    expect(cfg?.dominates('held', 'standard')).toBe(false);
    expect(cfg?.ipdom.get('start')).toBe('triage');
    expect(cfg?.ipdom.get('route')).toBe(EXIT);
    expect(cfg?.order).toEqual([
      'start',
      'triage',
      'route',
      'enhanced',
      'held',
      'review',
      'standard',
    ]);
    expect([...(cfg?.reachable ?? [])].sort()).toEqual([...(cfg?.nodeIds ?? [])]);
    expect(cfg?.reachesSuccess.has('held')).toBe(false);
    expect(cfg?.reachesSuccess.has('route')).toBe(true);
    expect(cfg?.edges.find((e) => e.id === 't04')).toMatchObject({
      kind: 'route',
      token: 'ROUTE:CONTEXT_REVIEW',
    });
    expect(cfg?.edges.find((e) => e.id === 't02')?.kind).toBe('guard');
  });

  it('reports a back-edge without a loop policy on the lowest edge ID (S06-AC-017)', () => {
    const output = compileDoc(
      procedure({
        transitions: [
          ...transitions(),
          { id: 't99', from: 'route', to: 'triage', on: 'ROUTE:REQUEST_CHANGES' },
        ],
      }),
    );
    expect(
      output.diagnostics.filter((d) => d.code === 'CYCLE_WITHOUT_LOOP_POLICY').map((d) => d.params),
    ).toEqual([{ edge: 't02', nodes: 'route, triage' }]);
  });

  it('reports a self-loop and a loop back to start', () => {
    const selfLoop = compileDoc(
      procedure({
        transitions: [...transitions(), { id: 't08', from: 'triage', to: 'triage', default: true }],
      }),
    );
    expect(selfLoop.diagnostics.map((d) => [d.code, d.params['edge']])).toContainEqual([
      'CYCLE_WITHOUT_LOOP_POLICY',
      't08',
    ]);
    const toStart = compileDoc(procedure({ transitions: retarget('t07', 'start') }));
    expect(codes(toStart)).toEqual(
      expect.arrayContaining(['ENTRY_HAS_INCOMING', 'CYCLE_WITHOUT_LOOP_POLICY']),
    );
  });

  it('gives the same order whatever the source order', () => {
    const reordered = procedure({
      steps: [...steps()].reverse(),
      transitions: [...transitions()].reverse(),
    });
    expect(compileDoc(reordered).state.cfg?.order).toEqual(
      compileDoc(procedure()).state.cfg?.order,
    );
  });

  it('marks the structure invalid on a missing entry or a dangling edge', () => {
    const dangling = compileDoc(procedure({ transitions: retarget('t07', 'nowhere') }));
    expect(codes(dangling)).toContain('DANGLING_EDGE');
    expect(dangling.state.cfg?.structureValid).toBe(false);
    const noStart = steps().map((step) =>
      step['id'] === 'start' ? { ...step, type: 'end', outcome: 'failure' } : step,
    );
    const missing = compileDoc(procedure({ steps: noStart }));
    expect(codes(missing)).toContain('ENTRY_MISSING');
    expect(missing.state.cfg?.structureValid).toBe(false);
  });
});
