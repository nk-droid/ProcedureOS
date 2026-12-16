import { describe, expect, it } from 'vitest';
import { codes, compileDoc, ENVIRONMENT, hash, procedure } from '../support.js';

type Item = Record<string, unknown>;
const block = () => procedure()['decisionRules'] as Item;
const rules = () => block()['rules'] as Item[];
const withRules = (changes: Item) => procedure({ decisionRules: { ...block(), ...changes } });

describe('rule-set analyses (T06-021)', () => {
  it('accepts the reference rule set', () => {
    expect(compileDoc(procedure()).diagnostics).toEqual([]);
  });

  it('reports a proceed route under unknown context with a counter-example (S06-AC-023)', () => {
    const output = compileDoc(
      withRules({ otherwise: { route: 'STANDARD', permittedDispositions: ['QUALIFIED'] } }),
    );
    expect(codes(output)).toEqual(['UNKNOWN_OUTCOME_UNHANDLED']);
    const [diagnostic] = output.diagnostics;
    expect(diagnostic?.location.pointer).toBe('/decisionRules/otherwise');
    expect(diagnostic?.params['route']).toBe('STANDARD');
    expect(diagnostic?.params['counterExample']).toMatch(/= null/);
    expect(diagnostic?.related[0]?.message).toMatch(/^counter-example: /);
  });

  it('reports a missing otherwise with a counter-example (S06-AC-023)', () => {
    const rest = Object.fromEntries(Object.entries(block()).filter(([key]) => key !== 'otherwise'));
    const output = compileDoc(procedure({ decisionRules: rest }));
    const unhandled = output.diagnostics.find((d) => d.code === 'UNKNOWN_OUTCOME_UNHANDLED');
    expect(unhandled?.params).toMatchObject({ route: 'no outcome' });
    expect(unhandled?.params['counterExample']).toContain('qualityContext.');
  });

  it('catches stale context that the rules ignore', () => {
    const lenient = rules().map((rule) =>
      rule['id'] === 'unresolvedContext'
        ? { ...rule, when: 'qualityContext.scopeResolved != true' }
        : rule,
    );
    const output = compileDoc(withRules({ rules: lenient }));
    const unhandled = output.diagnostics.filter((d) => d.code === 'UNKNOWN_OUTCOME_UNHANDLED');
    expect(unhandled.map((d) => d.params['counterExample'])).toEqual([
      expect.stringContaining("qualityContext.state = 'unknown'"),
      expect.stringContaining("qualityContext.state = 'unknown'"),
    ]);
  });

  it('declares route classes and keeps review and hold free of dispositions (S06-DR-044)', () => {
    const classes = { CONTEXT_REVIEW: 'review', ENHANCED: 'proceed', STANDARD: 'proceed' };
    const holding = rules().map((rule) =>
      rule['route'] === 'HOLD' ? { ...rule, permittedDispositions: ['QUALIFIED'] } : rule,
    );
    const output = compileDoc(
      withRules({ routeClasses: { ...classes, HOLD: 'hold' }, rules: holding }),
    );
    expect(output.diagnostics.map((d) => [d.code, d.params['route']])).toEqual([
      ['ROUTE_CLASS_VIOLATION', 'HOLD'],
    ]);
    const undeclared = compileDoc(withRules({ routeClasses: classes }));
    expect(undeclared.diagnostics.map((d) => [d.code, d.location.pointer])).toEqual([
      ['ROUTE_CLASS_UNDECLARED', '/decisionRules/rules/1/route'],
    ]);
  });

  it('reads route classes from the decision output schema', () => {
    const rest = Object.fromEntries(
      Object.entries(block()).filter(([key]) => key !== 'routeClasses'),
    );
    const env = {
      ...ENVIRONMENT,
      factSchemas: {
        ...ENVIRONMENT.factSchemas,
        'schema:qualification-route@1.0.0': {
          hash: hash('2'),
          content: {
            fields: { route: { type: 'string' } },
            routeClasses: {
              CONTEXT_REVIEW: 'review',
              HOLD: 'hold',
              ENHANCED: 'proceed',
              STANDARD: 'proceed',
            },
          },
        },
      },
    } as const;
    expect(compileDoc(procedure({ decisionRules: rest }), env).diagnostics).toEqual([]);
  });

  it('checks route transitions at the rule node', () => {
    const edges = procedure()['transitions'] as Item[];
    const missing = compileDoc(
      procedure({ transitions: edges.filter((edge) => edge['id'] !== 't05') }),
    );
    // "held" also becomes unreachable (structural analysis).
    expect(missing.diagnostics.map((d) => [d.code, d.params['route'] ?? d.params['node']])).toEqual(
      [
        ['ROUTE_UNHANDLED', 'HOLD'],
        ['NODE_UNREACHABLE', 'held'],
      ],
    );
    const extra = compileDoc(
      procedure({
        transitions: [...edges, { id: 't08', from: 'route', to: 'held', on: 'ROUTE:ESCALATE' }],
      }),
    );
    expect(extra.diagnostics.map((d) => [d.code, d.params['route']])).toEqual([
      ['ROUTE_NEVER_PRODUCED', 'ESCALATE'],
    ]);
  });

  it('requires the unknown-context path to reach an end', () => {
    const steps = [
      ...(procedure()['steps'] as Item[]),
      { id: 'limbo', type: 'decision', name: 'Limbo' },
    ];
    const edges = (procedure()['transitions'] as Item[]).map((edge) =>
      edge['id'] === 't04' ? { ...edge, to: 'limbo' } : edge,
    );
    const output = compileDoc(procedure({ steps, transitions: edges }));
    const routes = output.diagnostics.filter((d) => d.stage === 'CONTEXT');
    expect(routes.map((d) => [d.code, d.params['route']])).toEqual([
      ['UNREACHABLE_UNKNOWN_PATH', 'CONTEXT_REVIEW'],
    ]);
  });
});
