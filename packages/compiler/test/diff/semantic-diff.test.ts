import { CANONICAL_ENUMS, type DiffClass } from '@procedureos/contracts';
import { describe, expect, it } from 'vitest';
import { semanticDiff, type ProcedureIR, type SemanticDiff } from '../../src/index.js';
import { codes, compileDoc, containmentContract, procedure, qualification } from '../support.js';

/** T06-039: semantic diff (IF-22; S06-AC-036, S06-AC-037, S06-AC-038). */

type Item = Record<string, unknown>;

function irOf(document: Item): ProcedureIR {
  const output = compileDoc(document);
  expect(codes(output)).toEqual([]);
  if (output.ir === null) throw new Error('no IR');
  return output.ir;
}

function diffOf(from: ProcedureIR, to: ProcedureIR): SemanticDiff {
  const result = semanticDiff(from, to);
  if (!result.ok) throw new Error(result.reason);
  return result.diff;
}

const classes = (diff: SemanticDiff) => [...new Set(diff.changes.map((c) => c.class))].sort();

const FIRST_ARTICLE = 'evidence:first-article-inspection@1.1.0';

/** The demo's Tier 1b change: v1.1 adds a first-article inspection to the restricted route. */
function v11(): Item {
  const base = qualification({ releaseVersion: '1.1.0' });
  const rules = base['decisionRules'] as Item;
  return {
    ...base,
    evidenceContracts: [
      containmentContract(),
      { ...containmentContract(), key: 'first-article-inspection', version: '1.1.0' },
    ],
    obligations: {
      ...(base['obligations'] as Item),
      firstArticle: {
        applicability: 'activated_by_rule',
        node: 'inspectFirstArticle',
        evidenceContract: FIRST_ARTICLE,
      },
    },
    decisionRules: {
      ...rules,
      rules: (rules['rules'] as Item[]).map((rule) =>
        rule['id'] === 'applicableQualityRisk'
          ? { ...rule, activate: ['containment', 'firstArticle'] }
          : rule,
      ),
    },
    steps: [
      ...(base['steps'] as Item[]),
      {
        id: 'inspectFirstArticle',
        type: 'evidence_collection',
        name: 'Inspect first article',
        assignment: { role: 'quality' },
        evidence: [{ contract: FIRST_ARTICLE, requiredWhen: { obligation: 'firstArticle' } }],
      },
    ],
    transitions: [
      ...(base['transitions'] as Item[]).map((edge) =>
        edge['id'] === 't08' ? { ...edge, to: 'inspectFirstArticle' } : edge,
      ),
      { id: 't10', from: 'inspectFirstArticle', to: 'enhanced', on: 'COMPLETED' },
      { id: 't11', from: 'inspectFirstArticle', to: 'held', on: 'FAILED' },
    ],
    effectivity: { effectiveFrom: '2027-01-04T00:00:00Z' },
  };
}

let edits = 0;

/** A copy of `ir` changed by `edit`, with a fresh IR hash. */
function edited(ir: ProcedureIR, edit: (copy: Item) => void): ProcedureIR {
  const copy = JSON.parse(JSON.stringify(ir)) as Item;
  edit(copy);
  edits += 1;
  (copy['hashes'] as Item)['irHash'] = `sha256:${String(edits).padStart(64, 'f')}`;
  return copy as unknown as ProcedureIR;
}

function must<T>(value: T | undefined): T {
  if (value === undefined) throw new Error('fixture item missing');
  return value;
}
const list = (copy: Item, field: string) => copy[field] as Item[];
const byId = (copy: Item, field: string, id: string) =>
  must(list(copy, field).find((item) => item['id'] === id));

describe('semanticDiff', () => {
  it('reports the v1.0 → v1.1 change as material (S06-AC-036)', () => {
    const diff = diffOf(irOf(qualification()), irOf(v11()));
    expect(diff.identical).toBe(false);
    expect(diff.material).toBe(true);
    for (const cls of [
      'OBLIGATION_CHANGED',
      'EVIDENCE_CHANGED',
      'NODE_ADDED',
      'EFFECTIVITY_CHANGED',
    ] as const) {
      expect(diff.changes.filter((c) => c.class === cls && c.material).length).toBeGreaterThan(0);
    }
    expect(diff.changes.find((c) => c.class === 'NODE_ADDED')?.subject).toEqual({
      kind: 'node',
      id: 'inspectFirstArticle',
    });
    expect(diff.changes.some((c) => c.path === '/obligations/firstArticle')).toBe(true);
    expect(diff.nodeMapping).toContainEqual({
      from: null,
      to: 'inspectFirstArticle',
      class: 'ADDED',
    });
    // Material first, then by class (S06-DR-066); IDs are stable 16-hex digests.
    const order = diff.changes.map((c) => Number(!c.material));
    expect(order).toEqual([...order].sort());
    expect(diff.changes.every((c) => /^[0-9a-f]{16}$/.test(c.id))).toBe(true);
    expect(diffOf(irOf(qualification()), irOf(v11()))).toEqual(diff);
  });

  it('treats label, description and provenance edits as display only (S06-AC-037)', () => {
    const before = irOf(procedure());
    const after = irOf(
      procedure({
        description: 'Qualifies a supplier for one revision of a component.',
        steps: (procedure()['steps'] as Item[]).map((step) =>
          step['id'] === 'start' ? { ...step, name: 'Begin' } : step,
        ),
      }),
    );
    expect(after.hashes.semanticHash).toBe(before.hashes.semanticHash);
    const diff = diffOf(before, after);
    expect(diff.identical).toBe(true);
    expect(diff.material).toBe(false);
    expect(classes(diff)).toEqual(['DISPLAY_ONLY']);
    expect(diffOf(before, before).changes).toEqual([]);
  });

  it('maps a retyped node as INCOMPATIBLE and a replaced one as SPLIT (S06-AC-038)', () => {
    const base = irOf(procedure());
    const retyped = edited(base, (copy) => {
      byId(copy, 'nodes', 'review')['type'] = 'human_task';
    });
    const incompatible = diffOf(base, retyped);
    expect(incompatible.nodeMapping).toContainEqual({
      from: 'review',
      to: 'review',
      class: 'INCOMPATIBLE',
    });
    expect(classes(incompatible)).toEqual(['NODE_ADDED', 'NODE_REMOVED']);

    const split = edited(base, (copy) => {
      const review = byId(copy, 'nodes', 'review');
      copy['nodes'] = [
        ...list(copy, 'nodes').filter((node) => node['id'] !== 'review'),
        { ...review, id: 'reviewScope', replaces: ['review'] },
        { ...review, id: 'reviewFindings', replaces: ['review'] },
      ];
    });
    const diff = diffOf(base, split);
    expect(diff.nodeMapping.filter((m) => m.class === 'SPLIT')).toEqual([
      { from: 'review', to: 'reviewFindings', class: 'SPLIT' },
      { from: 'review', to: 'reviewScope', class: 'SPLIT' },
    ]);
    expect(diff.changes.filter((c) => c.detail === 'SPLIT').map((c) => c.class)).toEqual([
      'NODE_ADDED',
      'NODE_ADDED',
      'NODE_REMOVED',
    ]);

    const merged = edited(split, (copy) => {
      const scope = byId(copy, 'nodes', 'reviewScope');
      copy['nodes'] = [
        ...list(copy, 'nodes').filter((node) => !String(node['id']).startsWith('review')),
        { ...scope, id: 'reviewAll', replaces: ['reviewScope', 'reviewFindings'] },
      ];
    });
    expect(diffOf(split, merged).nodeMapping.filter((m) => m.class === 'MERGED')).toHaveLength(2);
  });

  it('refuses IRs of other procedures or IR majors', () => {
    const base = irOf(procedure());
    const other = edited(base, (copy) => {
      (copy['procedure'] as Item)['key'] = 'other.procedure';
    });
    const major = edited(base, (copy) => {
      copy['irVersion'] = '2.0.0';
    });
    expect(semanticDiff(base, other)).toEqual({
      ok: false,
      code: 'VALIDATION_FAILED',
      reason: 'KEY_MISMATCH',
    });
    expect(semanticDiff(base, major)).toMatchObject({ ok: false, reason: 'IR_MAJOR_MISMATCH' });
  });

  it('finds no change when only the edge order moves', () => {
    const edges = procedure()['transitions'] as Item[];
    const moved = irOf(procedure({ transitions: [...edges.slice(1), edges[0]] }));
    const diff = diffOf(irOf(procedure()), moved);
    expect(diff.changes).toEqual([]);
    expect(diff.identical).toBe(true);
  });

  it('marks an unreferenced optional input as non-material', () => {
    const base = irOf(procedure());
    const added = irOf(
      procedure({
        inputs: {
          ...(procedure()['inputs'] as Item),
          note: { type: 'string', required: false },
        },
      }),
    );
    const diff = diffOf(base, added);
    expect(diff.changes.map((c) => [c.class, c.material, c.subject.id])).toEqual([
      ['IO_SCHEMA_CHANGED', false, 'note'],
    ]);
  });

  it('produces every DiffClass', () => {
    const base = irOf(qualification());
    const edits: readonly [DiffClass, (copy: Item) => void][] = [
      ['NODE_ADDED', (c) => list(c, 'nodes').push({ ...byId(c, 'nodes', 'held'), id: 'extra' })],
      ['NODE_REMOVED', (c) => (c['nodes'] = list(c, 'nodes').filter((n) => n['id'] !== 'held'))],
      ['DISPLAY_ONLY', (c) => ((c['labels'] as Item)['defaultLocale'] = 'de')],
      [
        'ASSIGNMENT_CHANGED',
        (c) => {
          byId(c, 'nodes', 'collectContainment')['assignment'] = null;
        },
      ],
      ['IO_SCHEMA_CHANGED', (c) => (must(list(c, 'inputs')[0])['required'] = false)],
      ['CONDITION_CHANGED', (c) => (byId(c, 'edges', 't01')['on'] = 'DONE')],
      ['EVIDENCE_CHANGED', (c) => (must(list(c, 'evidenceRequirements')[0])['minItems'] = 2)],
      [
        'APPROVAL_POLICY_CHANGED',
        (c) => (((c['policies'] as Item)['waivers'] as Item)['maxDuration'] = 'P1D'),
      ],
      ['ACTION_CHANGED', (c) => (byId(c, 'nodes', 'collectContainment')['retry'] = { max: 3 })],
      [
        'EXCEPTION_PATH_CHANGED',
        (c) => (byId(c, 'nodes', 'collectContainment')['timeout'] = { after: 'P1D' }),
      ],
      [
        'COMPLETION_CHANGED',
        (c) => ((c['completion'] as Item)['retainOpenFindingAndFollowUp'] = 'changed'),
      ],
      [
        'DEPENDENCY_CHANGED',
        (c) =>
          (must(((c['dependencies'] as Item)['refs'] as Item[])[0])['contentHash'] =
            `sha256:${'e'.repeat(64)}`),
      ],
      ['SCOPE_CHANGED', (c) => (c['qualificationScope'] = { kind: 'supplier' })],
      [
        'CONTEXT_CONTRACT_CHANGED',
        (c) => ((c['onMaterialContextChange'] as Item)['action'] = 'ROUTE_TO_CONTEXT_REVIEW'),
      ],
      [
        'RULE_CHANGED',
        (c) => (must(((c['decisionRules'] as Item)['rules'] as Item[])[0])['order'] = 9),
      ],
      ['OBLIGATION_CHANGED', (c) => (must(list(c, 'obligations')[0])['waivable'] = true)],
      [
        'DISPOSITION_POLICY_CHANGED',
        (c) =>
          (((c['decisionRules'] as Item)['otherwise'] as Item)['permittedDispositions'] = ['X']),
      ],
      ['EFFECTIVITY_CHANGED', (c) => (c['effectivity'] = { effectiveFrom: null })],
    ];
    expect(edits.map(([cls]) => cls).sort()).toEqual([...CANONICAL_ENUMS.DiffClass].sort());
    const problems: string[] = [];
    for (const [cls, edit] of edits) {
      const diff = diffOf(base, edited(base, edit));
      const found = classes(diff);
      if (!found.includes(cls)) problems.push(`${cls}: ${found.join(',')}`);
      if (diff.counts[cls] === 0) problems.push(`${cls}: not counted`);
      const material = diff.changes.filter((c) => c.class === cls).every((c) => c.material);
      if (material !== (cls !== 'DISPLAY_ONLY'))
        problems.push(`${cls}: material ${String(material)}`);
    }
    expect(problems).toEqual([]);
  });
});
