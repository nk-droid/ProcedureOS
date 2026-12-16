import { describe, expect, it } from 'vitest';
import type { CompileOutput } from '../../src/index.js';
import { compileDoc, ENVIRONMENT, hash, procedure } from '../support.js';

type Item = Record<string, unknown>;
const steps = () => procedure()['steps'] as Item[];
const edges = () => procedure()['transitions'] as Item[];
const errors = (output: CompileOutput) =>
  output.diagnostics.filter((d) => d.severity === 'ERROR').map((d) => d.code);

describe('structural analyses (T06-020, S06-AC-012)', () => {
  it('reports each structural defect with exactly its code', () => {
    const noStart = procedure({
      steps: steps().filter((s) => s['id'] !== 'start'),
      transitions: edges().filter((e) => e['id'] !== 't01'),
    });
    const orphan = procedure({
      steps: [...steps(), { id: 'orphan', type: 'end', name: 'Orphan', outcome: 'failure' }],
    });
    const dangling = procedure({
      transitions: [...edges(), { id: 't08', from: 'triage', to: 'nowhere', default: true }],
    });
    const deadEnd = procedure({
      steps: [
        ...steps(),
        { id: 'stuck', type: 'human_task', name: 'Stuck', assignment: { role: 'buyer' } },
      ],
      transitions: [...edges(), { id: 't08', from: 'triage', to: 'stuck', default: true }],
    });
    const endWithExit = procedure({
      transitions: [...edges(), { id: 't08', from: 'standard', to: 'held' }],
    });
    expect(errors(compileDoc(noStart))).toEqual(['ENTRY_MISSING']);
    expect(errors(compileDoc(orphan))).toEqual(['NODE_UNREACHABLE']);
    expect(errors(compileDoc(dangling))).toEqual(['DANGLING_EDGE']);
    expect(errors(compileDoc(deadEnd))).toEqual(['DEAD_END_NODE']);
    expect(errors(compileDoc(endWithExit))).toEqual(['INVALID_TRANSITION']);
  });

  it('checks outcome tokens, duplicates and coverage per node type', () => {
    const approval = {
      id: 'approve',
      type: 'approval',
      name: 'Approve',
      approverRole: 'quality',
      sod: { forbidRequester: true, forbidPerformersOf: [] },
    };
    const output = compileDoc(
      procedure({
        steps: [...steps(), approval],
        transitions: [
          ...edges().map((e) => (e['id'] === 't07' ? { ...e, to: 'approve' } : e)),
          { id: 't08', from: 'approve', to: 'standard', on: 'APPROVE' },
          { id: 't09', from: 'approve', to: 'held', on: 'APPROVE' },
          { id: 't10', from: 'approve', to: 'held', on: 'DONE' },
        ],
      }),
    );
    // The controlled approval also needs a revalidation checkpoint (context analysis).
    const graph = output.diagnostics.filter((d) => d.stage !== 'CONTEXT');
    expect(graph.map((d) => [d.code, d.params['id'] ?? d.params['outcome']])).toEqual([
      ['APPROVAL_OUTCOME_UNHANDLED', 'REJECT'],
      ['APPROVAL_OUTCOME_UNHANDLED', 'REQUEST_CHANGES'],
      ['INVALID_TRANSITION', 't09'],
      ['INVALID_TRANSITION', 't10'],
    ]);
    expect(
      compileDoc(
        procedure({ steps: steps().filter((s) => s['outcome'] !== 'success') }),
      ).diagnostics.map((d) => d.code),
    ).toContain('TERMINAL_MISSING');
  });
});

const ACTION = 'action:supplier.register@1.0.0';
const withAction = (inputs: Record<string, string>, extra: Item = {}) => {
  const action = {
    id: 'register',
    type: 'service_action',
    name: 'Register',
    action: ACTION,
    inputs,
    ...extra,
  };
  return procedure({
    steps: [...steps(), action],
    transitions: [
      ...edges().map((e) => (e['id'] === 't07' ? { ...e, to: 'register' } : e)),
      { id: 't08', from: 'register', to: 'standard', on: 'SUCCEEDED' },
      { id: 't09', from: 'register', to: 'held', on: 'FAILED' },
    ],
  });
};
const ACTIONS = {
  ...ENVIRONMENT,
  actions: {
    [ACTION]: {
      hash: hash('action'),
      content: {
        inputs: {
          supplierId: { type: 'string', required: true },
          creditLimit: { type: 'string' },
        },
        outputs: { registrationId: { type: 'string' } },
      },
    },
  },
};

describe('dataflow and binding checks (T06-022, S06-AC-013)', () => {
  it('reports a missing required input and a decimal bound to a string, with fixes', () => {
    const output = compileDoc(withAction({ creditLimit: '1500.00' }), ACTIONS);
    expect(output.diagnostics.map((d) => [d.code, d.location.pointer])).toEqual([
      ['MISSING_REQUIRED_BINDING', '/steps/7'],
      ['BINDING_TYPE_MISMATCH', '/steps/7/inputs/creditLimit'],
    ]);
    for (const d of output.diagnostics) expect(d.suggestedFix?.description).toBeTruthy();
    expect(output.diagnostics[0]?.suggestedFix?.edits).toEqual([
      { pointer: '/steps/7/inputs/supplierId', op: 'add', value: '' },
    ]);
    expect(
      compileDoc(withAction({ supplierId: 'inputs.supplierId' }), ACTIONS).diagnostics,
    ).toEqual([]);
  });

  it('requires node outputs to dominate their readers', () => {
    const output = compileDoc(
      procedure({
        transitions: edges().map((e) =>
          e['id'] === 't02'
            ? { ...e, when: `${String(e['when'])} and nodes.route.output.route == 'X'` }
            : e,
        ),
      }),
    );
    expect(
      output.diagnostics.map((d) => [d.code, d.params['node'], d.location.edgeId]),
    ).toContainEqual(['NODE_OUTPUT_NOT_DOMINATING', 'route', 't02']);
  });

  it('checks fact declarations against the fact schema and declared rule inputs', () => {
    const quality = (procedure()['contextFacts'] as { qualityContext: Item }).qualityContext;
    const fields = { ...(quality['fields'] as Item), scopeResolved: { type: 'boolean' } };
    const rules = procedure()['decisionRules'] as Item;
    const [first, ...rest] = rules['rules'] as Item[];
    const output = compileDoc(
      procedure({
        contextFacts: { qualityContext: { ...quality, fields } },
        decisionRules: { ...rules, rules: [{ ...first, inputs: ['scopeResolved'] }, ...rest] },
      }),
    );
    expect(output.diagnostics.map((d) => [d.code, d.location.pointer])).toEqual([
      ['CONTEXT_FACT_TYPE_INCOMPATIBLE', '/contextFacts/qualityContext/fields/scopeResolved'],
      ['RULE_INPUT_DECLARATION_MISMATCH', '/decisionRules/rules/0/inputs'],
    ]);
    expect(output.diagnostics[1]?.suggestedFix?.edits[0]?.value).toEqual([
      'qualityContext.scopeResolved',
      'qualityContext.state',
    ]);
  });
});

const contract = (methods: string[], verifiers?: string[]) => ({
  key: 'scoped-containment',
  version: '1.0.0',
  title: 'Containment record',
  evidenceTypes: ['document_reference'],
  fields: { summary: { type: 'string' } },
  acceptableVerificationMethods: methods,
  ...(verifiers === undefined ? {} : { verifiers }),
  applicability: { scopeDimensions: [], subjectRevisionRequired: false },
});
const EVIDENCE = [{ contract: 'evidence:scoped-containment@1.0.0' }];

describe('evidence satisfiability (T06-024, S06-AC-016)', () => {
  it('rejects evidence on a decision node and unverifiable SOURCE_CONFIRMED', () => {
    const onDecision = procedure({
      evidenceContracts: [contract(['HUMAN_ATTESTED'])],
      steps: steps().map((s) => (s['id'] === 'triage' ? { ...s, evidence: EVIDENCE } : s)),
    });
    expect(compileDoc(onDecision).diagnostics.map((d) => [d.code, d.location.pointer])).toEqual([
      ['EVIDENCE_UNSATISFIABLE', '/steps/1/evidence/0'],
    ]);
    const collect = {
      id: 'collect',
      type: 'evidence_collection',
      name: 'Collect',
      assignment: { role: 'buyer' },
      evidence: EVIDENCE,
    };
    const collecting = (methods: string[], verifiers?: string[]) =>
      procedure({
        evidenceContracts: [contract(methods, verifiers)],
        steps: [...steps(), collect],
        transitions: [
          ...edges().map((e) => (e['id'] === 't07' ? { ...e, to: 'collect' } : e)),
          { id: 't08', from: 'collect', to: 'standard', on: 'COMPLETED' },
          { id: 't09', from: 'collect', to: 'held', on: 'FAILED' },
        ],
      });
    expect(compileDoc(collecting(['SOURCE_CONFIRMED'])).diagnostics.map((d) => d.code)).toEqual([
      'EVIDENCE_UNSATISFIABLE',
    ]);
    expect(compileDoc(collecting(['SOURCE_CONFIRMED'], ['jira-readback'])).diagnostics).toEqual([]);
  });
});
