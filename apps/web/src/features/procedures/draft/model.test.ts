import { describe, expect, it } from 'vitest';
import {
  accept,
  assign,
  attentionOf,
  bindingOf,
  brokenLine,
  edit,
  modelOf,
  placeOf,
  rangeOf,
  rangeOfLine,
  attentionCounts,
} from './model.js';

const mark = (extra = {}) => ({ provenanceClass: 'AI_SUGGESTION', status: 'PROPOSED', ...extra });

const DOCUMENT = {
  schemaVersion: '1.1',
  key: 'a.procedure',
  roles: {
    reviewer: { binding: 'role-mapping:supplier-quality', label: 'Quality reviewer' },
    buyer: {
      binding: 'role-mapping:unmapped-buyer',
      label: 'Buyer',
      'x-pos-extraction': mark({ placeholder: 'ROLE_MAPPING' }),
    },
  },
  steps: [
    { id: 'start', type: 'start' },
    {
      id: 'collect',
      type: 'human_task',
      name: 'Collect identity',
      instructions: 'Ask the supplier.',
      assignment: { role: 'buyer' },
      provenance: [{ clause: 'source-clause:id:SQ-3.1' }, 'source-clause:id:SQ-3.2'],
      'x-pos-extraction': mark(),
    },
    { id: 'choose', type: 'decision', name: 'Is it complete?' },
    { id: 'approve', type: 'approval', name: 'Approve', approverRole: 'reviewer' },
  ],
  transitions: [
    { id: 't01', from: 'collect', to: 'choose' },
    {
      id: 't02',
      from: 'choose',
      to: 'approve',
      when: 'false',
      'x-pos-extraction': mark({ placeholder: 'CONDITION', conditionText: 'Yes: all known' }),
    },
  ],
  obligations: {
    inspect: { node: 'collect', label: 'Inspect', applicability: 'conditional', when: 'not true' },
    always: { node: 'approve', label: 'Sign', applicability: 'always' },
  },
};

describe('the draft model', () => {
  it('reads roles, steps with their branches, and rules, with citations and suggestions', () => {
    const model = modelOf(DOCUMENT);
    expect(model.roles).toMatchObject([
      { id: 'reviewer', mapping: 'supplier-quality', suggestion: undefined },
      { id: 'buyer', mapping: 'unmapped-buyer', suggestion: { placeholder: 'ROLE_MAPPING' } },
    ]);
    expect(model.steps.map((step) => step.performer?.role)).toEqual([
      undefined,
      'buyer',
      undefined,
      'reviewer',
    ]);
    expect(model.steps[1]).toMatchObject({ clauses: ['SQ-3.1', 'SQ-3.2'], branches: [] });
    expect(model.steps[2]?.branches).toMatchObject([
      { when: 'false', to: 'Approve', suggestion: { conditionText: 'Yes: all known' } },
    ]);
    expect(model.rules).toMatchObject([
      { id: 'inspect', step: 'Collect identity', when: 'not true' },
      { id: 'always', when: undefined },
    ]);
    expect(attentionCounts(model)).toEqual({ open: 3, needed: 2 });
  });

  it('reads a document of any shape', () => {
    expect(modelOf({})).toEqual({ roles: [], steps: [], rules: [] });
    expect(modelOf({ steps: 'none', roles: [1], transitions: {}, obligations: null })).toEqual({
      roles: [],
      steps: [],
      rules: [],
    });
  });

  it('changes one field, settles a plain suggestion and leaves the rest as it was', () => {
    const changed = edit(DOCUMENT, ['steps', 1], ['name'], 'Collect the supplier identity');
    const collect = Object.fromEntries(
      Object.entries(DOCUMENT.steps[1] ?? {}).filter(([key]) => key !== 'x-pos-extraction'),
    );
    expect(changed).toEqual({
      ...DOCUMENT,
      steps: DOCUMENT.steps.map((step, index) =>
        index === 1 ? { ...collect, name: 'Collect the supplier identity' } : step,
      ),
    });
    expect(modelOf(DOCUMENT).steps[1]?.name).toBe('Collect identity');
  });

  it('keeps a placeholder marked until the missing part is given', () => {
    const labelled = edit(DOCUMENT, ['roles', 'buyer'], ['label'], 'Purchasing');
    expect(modelOf(labelled).roles[1]?.suggestion?.placeholder).toBe('ROLE_MAPPING');
    const bound = edit(labelled, ['roles', 'buyer'], ['binding'], bindingOf(' procurement '));
    expect(modelOf(bound).roles[1]).toMatchObject({
      label: 'Purchasing',
      mapping: 'procurement',
      suggestion: undefined,
    });
    const written = edit(DOCUMENT, ['transitions', 1], ['when'], 'context.known == true');
    expect(modelOf(written).steps[2]?.branches[0]).toMatchObject({
      when: 'context.known == true',
      suggestion: undefined,
    });
  });

  it('sets a nested field and accepts a suggestion as it is', () => {
    const assigned = edit(DOCUMENT, ['steps', 1], ['assignment', 'role'], 'reviewer');
    expect(modelOf(assigned).steps[1]).toMatchObject({
      performer: { role: 'reviewer' },
      suggestion: undefined,
    });
    const accepted = modelOf(accept(DOCUMENT, ['steps', 1]));
    expect(accepted.steps[1]).toMatchObject({ name: 'Collect identity', suggestion: undefined });
    expect(attentionCounts(accepted)).toEqual({ open: 2, needed: 2 });
  });
});

describe('a step with nobody to do it', () => {
  const document = {
    ...DOCUMENT,
    roles: {
      ...DOCUMENT.roles,
      unassigned: {
        binding: 'role-mapping:unmapped-unassigned',
        label: 'Unassigned',
        'x-pos-extraction': mark({ placeholder: 'ROLE_MAPPING' }),
      },
    },
    steps: [
      { id: 'one', type: 'human_task', name: 'One', assignment: { role: 'unassigned' } },
      { id: 'two', type: 'approval', name: 'Two', approverRole: 'unassigned' },
    ],
  };
  const give = (of: typeof document, index: number) => {
    const step = modelOf(of).steps[index];
    if (step === undefined) throw new Error('no step');
    return assign(of, step, 'reviewer') as typeof document;
  };

  it('needs a person, and the stand-in role goes once every step has someone', () => {
    expect(modelOf(document).steps.map(attentionOf)).toEqual(['needed', 'needed']);
    expect(placeOf(modelOf(document), { kind: 'MISSING_ROLE', item: 'step:one' })).toMatchObject({
      done: false,
    });
    const first = give(document, 0);
    expect(modelOf(first).steps.map(attentionOf)).toEqual([null, 'needed']);
    expect(Object.keys(first.roles)).toContain('unassigned');
    const both = give(first, 1);
    expect(modelOf(both).steps[1]?.performer?.role).toBe('reviewer');
    expect(Object.keys(both.roles)).toEqual(['reviewer', 'buyer']);
    expect(placeOf(modelOf(both), { kind: 'MISSING_ROLE', item: 'step:two' })).toMatchObject({
      done: true,
    });
  });
});

describe('the open points of a drafting run', () => {
  const document = {
    ...DOCUMENT,
    steps: DOCUMENT.steps.map((step) =>
      step.id === 'collect'
        ? { ...step, 'x-pos-extraction': mark({ item: 'step:collectIdentity' }) }
        : step,
    ),
  };
  const place = (kind: string, item: string | null, of: object = document) =>
    placeOf(modelOf(of as typeof document), { kind, item });

  it('finds the element by its mark, else by its id, and says when it is settled', () => {
    expect(place('GROUNDING_MISMATCH', 'step:collectIdentity')).toEqual({
      path: ['steps', 1],
      done: false,
    });
    expect(place('UNBOUND_ROLE', 'role:buyer')).toEqual({ path: ['roles', 'buyer'], done: false });
    const bound = edit(document, ['roles', 'buyer'], ['binding'], bindingOf('procurement'));
    expect(place('UNBOUND_ROLE', 'role:buyer', bound)).toMatchObject({ done: true });
    expect(place('UNBOUND_CONDITION', 'obligation:inspect')?.path).toEqual([
      'obligations',
      'inspect',
    ]);
  });

  it('leads a decision to its open condition and evidence to its step', () => {
    expect(place('UNBOUND_CONDITION', 'step:choose')).toEqual({
      path: ['transitions', 1],
      done: false,
    });
    const written = edit(document, ['transitions', 1], ['when'], 'a == b');
    expect(place('UNBOUND_CONDITION', 'step:choose', written)).toEqual({
      path: ['steps', 2],
      done: true,
    });
    expect(place('UNBOUND_EVIDENCE_CONTRACT', 'evidence:approve#1')).toEqual({
      path: ['steps', 3],
      done: false,
    });
  });

  it('has no place for a point about the source', () => {
    expect(place('UNMAPPED_CLAUSE', null)).toBeUndefined();
    expect(place('UNKNOWN_REFERENCE', 'step:leftOut')).toBeUndefined();
  });
});

describe('finding a place in the text', () => {
  const text = [
    "schemaVersion: '1.1'",
    'roles:',
    '  buyer: { binding: role-mapping:unmapped-buyer, label: Buyer }',
    'steps:',
    '  - id: collect',
    '    name: Collect identity',
    '  - { id: choose, type: decision }',
    'transitions:',
    '  - id: t02',
    '    from: choose',
    "    when: 'false'",
  ].join('\n');
  const document = {
    roles: { buyer: {} },
    steps: [{ id: 'collect', name: 'Collect identity' }, { id: 'choose' }],
    transitions: [{ id: 't02', when: 'false' }],
  };
  const at = (pointer: string) => {
    const range = rangeOf(text, document, pointer);
    return range === undefined ? undefined : text.slice(range.start, range.end).trim();
  };

  it('finds an element by its id and a field under it', () => {
    expect(at('/steps/0')).toBe('- id: collect');
    expect(at('/steps/0/name')).toBe('name: Collect identity');
    expect(at('/steps/1')).toBe('- { id: choose, type: decision }');
    expect(at('/transitions/0/when')).toBe("when: 'false'");
    expect(at('/roles/buyer')).toBe(
      'buyer: { binding: role-mapping:unmapped-buyer, label: Buyer }',
    );
  });

  it('stays at the nearest place it knows', () => {
    expect(at('/steps/0/assignment/role')).toBe('- id: collect');
    expect(at('/completion')).toBeUndefined();
    expect(at('')).toBeUndefined();
  });

  it('reads the line of a parse error and finds that line', () => {
    expect(brokenLine([{ path: 'payload.yamlText' }, { path: 'payload.yamlText.lines[5]' }])).toBe(
      5,
    );
    expect(brokenLine([{ path: 'payload.document' }])).toBeUndefined();
    const range = rangeOfLine(text, 5);
    expect(text.slice(range.start, range.end)).toBe('  - id: collect');
    expect(rangeOfLine('a', 9)).toEqual({ start: 0, end: 1 });
  });
});
