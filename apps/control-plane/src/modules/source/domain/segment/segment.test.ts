import { ClauseSpan } from '@procedureos/contracts';
import type { SourceBlockModel } from '@procedureos/contracts';
import { describe, expect, it } from 'vitest';
import {
  NORTHSTAR_CLAUSE_IDS,
  NORTHSTAR_SOP_ADF,
  NORTHSTAR_SOP_STORAGE,
} from '../../__tests__/fixtures/northstar-sop.js';
import { normalizeBody } from '../normalize/block-model.js';
import { dedupeAnchors, newLineageKey, slug, slugPath } from './anchors.js';
import { compileClauseIdPattern, DEFAULT_CLAUSE_ID_PATTERN } from './clause-id.js';
import type { ClauseIdMatcher } from './clause-id.js';
import { operativeHint } from './operative-hint.js';
import { segment, SEGMENTER_VERSION, splitRanges } from './segmenter.js';
import type { SegmentedClause } from './segmenter.js';

/** T04-006: clause segmentation, IDs, anchors and hints (S04-DR-030 – S04-DR-036, S04-DR-009). */

function matcher(pattern?: string): ClauseIdMatcher {
  const compiled = compileClauseIdPattern(pattern);
  if (!compiled.ok) throw new Error('pattern invalid');
  return compiled.matcher;
}

function model(document: unknown): SourceBlockModel {
  const result = normalizeBody({ format: 'ADF', document });
  if (!result.ok) throw new Error(result.failure.kind);
  return result.model;
}

function clauses(m: SourceBlockModel, pattern?: string) {
  const result = segment(m, matcher(pattern));
  if (!result.ok) throw new Error(result.failure.kind);
  return result;
}

const doc = (...content: unknown[]) => ({ type: 'doc', version: 1, content });
const p = (text: string) => ({ type: 'paragraph', content: [{ type: 'text', text }] });
const h = (level: number, text: string) => ({
  type: 'heading',
  attrs: { level },
  content: [{ type: 'text', text }],
});
type Item = string | [string, Item[]];
const ul = (...items: Item[]): unknown => ({
  type: 'bulletList',
  content: items.map((item) =>
    typeof item === 'string'
      ? { type: 'listItem', content: [p(item)] }
      : { type: 'listItem', content: [p(item[0]), ul(...item[1])] },
  ),
});
const table = (...rows: string[][]) => ({
  type: 'table',
  content: rows.map((cells) => ({
    type: 'tableRow',
    content: cells.map((cell) => ({ type: 'tableCell', content: [p(cell)] })),
  })),
});

/** One line per clause, for the golden file. */
const render = (list: readonly SegmentedClause[]) =>
  `${list
    .map((c) =>
      [
        String(c.seq),
        c.anchor,
        c.structureKind,
        `ord=${String(c.ordinal)}`,
        `blocks=${c.blockIds.join(',')}`,
        c.operativeHint,
        JSON.stringify(c.text),
      ].join(' '),
    )
    .join('\n')}\n`;

describe('Northstar SOP (S19 manifest)', () => {
  it('reproduces the S19 clause references as anchors, from both representations', () => {
    for (const result of [
      normalizeBody({ format: 'ADF', document: NORTHSTAR_SOP_ADF }),
      normalizeBody({ format: 'STORAGE', xhtml: NORTHSTAR_SOP_STORAGE }),
    ]) {
      if (!result.ok) throw new Error('normalization failed');
      const { clauses: list, warnings } = clauses(result.model);
      expect(list.map((c) => c.anchor)).toEqual(NORTHSTAR_CLAUSE_IDS.map((id) => `id:${id}`));
      expect(list.every((c) => c.structureKind === 'HEADING_SECTION')).toBe(true);
      expect(warnings).toEqual([]);
    }
  });

  it('keeps each section body in its clause and a sub-clause out of its parent', () => {
    const { clauses: list } = clauses(model(NORTHSTAR_SOP_ADF));
    const byId = new Map(list.map((c) => [c.explicitClauseId, c]));
    expect(byId.get('SQ-2.1')?.text.split('\n')).toHaveLength(6);
    expect(byId.get('SQ-5.2')?.text).toContain('Compliance review | Compliance | In parallel');
    expect(byId.get('SQ-4.3')?.text).toBe(
      '[SQ-4.3] Findings\nFindings for the supplier must be considered.',
    );
    expect(byId.get('SQ-4.3.1')?.headingPath.at(-1)).toBe('[SQ-4.3] Findings');
    expect(byId.get('SQ-8.1')?.text).not.toContain('toc');
  });
});

describe('boundaries and anchors (S04-AC-007)', () => {
  const page = doc(
    h(1, 'Line maintenance SOP'),
    p('This procedure covers line maintenance.'),
    h(2, '[LM-1] Preparation'),
    p('Isolate the line before work.'),
    ul('Wear gloves', 'Lock out the panel'),
    h(3, 'Tools'),
    p('A torque wrench.'),
    h(2, 'Execution'),
    ul(
      ['LM-2.1 Torque the bolts to spec.', ['Use the calibrated wrench']],
      'Record the torque values.',
    ),
    p('LM-2.2: Verify the seal.'),
    ul('Check the gasket'),
    p('Note: see LM-2.1 for torque.'),
    { type: 'rule' },
    h(2, '[LM-2.2] Duplicate heading'),
    table(['Step', 'Check'], ['LM-3.1', 'Pressure holds'], ['Visual', 'No leaks']),
    h(2, 'Execution'),
    p('Second section with the same heading.'),
  );
  const result = clauses(model(page));

  it('matches the golden clause list', async () => {
    await expect(render(result.clauses)).toMatchFileSnapshot('./__golden__/mixed-page.clauses.txt');
  });

  it('gives a duplicate ID ~2 and reports it', () => {
    expect(result.clauses.map((c) => c.anchor)).toContain('id:LM-2.2~2');
    expect(result.warnings).toEqual([
      { code: 'CLAUSE_ID_DUPLICATE', blockId: expect.any(String) as string, detail: 'LM-2.2' },
    ]);
  });

  it('matches IDs in a table first cell and never mid-sentence', () => {
    const row = result.clauses.find((c) => c.explicitClauseId === 'LM-3.1');
    expect(row).toMatchObject({ structureKind: 'TABLE_ROW', text: 'LM-3.1 | Pressure holds' });
    const note = result.clauses.find((c) => c.text.startsWith('Note:'));
    expect(note?.explicitClauseId).toBeUndefined();
    expect(note?.anchor).toMatch(/^h:line-maintenance-sop\/execution\/p\d+~[0-9a-f]{8}$/);
  });

  it('records spans that point back into block text', () => {
    const m = model(page);
    const blocks = new Map(m.blocks.map((b) => [b.blockId, b.text]));
    for (const c of result.clauses) {
      for (const span of c.spans) {
        expect(ClauseSpan.safeParse(span).success).toBe(true);
        const len = span.charEnd - span.charStart;
        expect(c.text.slice(span.clauseOffset, span.clauseOffset + len)).toBe(
          blocks.get(span.blockId)?.slice(span.charStart, span.charEnd),
        );
      }
    }
  });
});

describe('limits (S04-AC-026, S04-DR-009)', () => {
  it('splits a 30,000-character paragraph into continuation parts without losing text', () => {
    const sentence = 'Operators must verify the torque value. ';
    const long = sentence.repeat(750).trim();
    expect(long.length).toBeGreaterThan(29_000);
    const { clauses: list, warnings } = clauses(model(doc(p(long))));
    expect(list.map((c) => c.structureKind)).toEqual(['PARAGRAPH', 'CONTINUATION']);
    expect(list[1]?.anchor).toBe(`${list[0]?.anchor ?? ''}.c2`);
    expect(list.every((c) => c.textLength <= 20_000)).toBe(true);
    expect(list[0]?.text.endsWith('.')).toBe(true);
    expect(list.map((c) => c.text).join(' ')).toBe(long);
    expect(list[1]?.spans[0]).toMatchObject({
      blockId: 'b1',
      clauseOffset: 0,
      charStart: (list[0]?.textLength ?? 0) + 1,
    });
    expect(warnings).toEqual([{ code: 'CLAUSE_SPLIT', blockId: 'b1' }]);
  });

  it('cuts text without spaces hard, never inside a surrogate pair', () => {
    expect(splitRanges('ab'.repeat(15), 20)).toEqual([
      [0, 20],
      [20, 30],
    ]);
    expect(splitRanges(`${'a'.repeat(19)}😀b`, 20)).toEqual([
      [0, 19],
      [19, 22],
    ]);
  });

  it('fails with SOURCE_TOO_LARGE above 2,000 clauses and accepts 2,000', () => {
    const paragraphs = (n: number) =>
      Array.from({ length: n }, (_, i) => p(`Paragraph ${String(i)}`));
    expect(segment(model(doc(...paragraphs(2001))), matcher())).toEqual({
      ok: false,
      failure: { kind: 'SOURCE_TOO_LARGE', limit: 'clauses' },
    });
    expect(clauses(model(doc(...paragraphs(2000)))).clauses).toHaveLength(2000);
  });

  it('yields no clauses for a heading-only document', () => {
    expect(clauses(model(doc(h(1, 'Title'), h(2, 'Empty section')))).clauses).toEqual([]);
  });
});

describe('clause IDs (S04-DR-030)', () => {
  const m = matcher();
  it.each([
    ['SQ-1.1 Scope', 'SQ-1.1'],
    ['[SQ-4.3.1] Applicable findings', 'SQ-4.3.1'],
    ['4.3.1 Applicable', '4.3.1'],
    ['QS-7.1a: Torque', 'QS-7.1a'],
    ['QS-4.2abc tail', 'QS-4'],
    ['LM-2', 'LM-2'],
    ['1 Scope', undefined],
    ['A-1 Single letter prefix', undefined],
    ['sq-1.1 lowercase', undefined],
    ['See SQ-1.1 for details', undefined],
  ])('%j → %j', (text, id) => {
    expect(m.match(text)).toBe(id);
  });

  it('accepts overrides that compile in RE2 with at most one group', () => {
    expect(matcher('^(R\\d+)').match('R12 Rule')).toBe('R12');
    expect(matcher('^R\\d+').match('R7 Rule')).toBe('R7');
    expect(matcher('^(R\\d+)').match('Rule R12')).toBeUndefined();
  });

  it.each([
    ['lookahead', '^(SQ-\\d+)(?=\\s)'],
    ['lookbehind', '(?<=x)SQ'],
    ['backreference', '^(a)\\1'],
    ['two groups', '^(SQ)-(\\d+)'],
    ['201 characters', `^(${'a'.repeat(198)})`],
    ['empty', ''],
    ['unbalanced', '^(SQ'],
  ])('refuses %s with CLAUSE_PATTERN_INVALID', (_name, pattern) => {
    expect(compileClauseIdPattern(pattern)).toEqual({
      ok: false,
      code: 'CUSTOM:CLAUSE_PATTERN_INVALID',
    });
  });

  it('keeps the default pattern within the override limit', () => {
    expect(DEFAULT_CLAUSE_ID_PATTERN.length).toBeLessThanOrEqual(200);
  });
});

describe('anchors and lineage keys (S04-DR-032, S04-DR-033)', () => {
  it.each([
    ['1 Scope', '1-scope'],
    ['Qualité & Sécurité!', 'qualite-securite'],
    ['---', '_'],
    ['שלום', '_'],
    ['a'.repeat(50), 'a'.repeat(40)],
    [`${'b'.repeat(39)} c`, 'b'.repeat(39)],
  ])('slug(%j) = %j', (heading, expected) => {
    expect(slug(heading)).toBe(expected);
  });

  it('roots an empty heading path at _ and dedupes in document order', () => {
    expect(slugPath([])).toBe('_');
    expect(slugPath(['A b', 'C'])).toBe('a-b/c');
    expect(dedupeAnchors(['x', 'y', 'x', 'x', 'x~2'])).toEqual(['x', 'y', 'x~2', 'x~3', 'x~2~2']);
  });

  it('keeps explicit lineage keys and versions derived ones', () => {
    expect(newLineageKey('id:SQ-1.1', 3)).toBe('id:SQ-1.1');
    expect(newLineageKey('h:_/p1~0a1b2c3d', 3)).toBe('ln:h:_/p1~0a1b2c3d@v3');
  });
});

describe('operative hints (S04-DR-034)', () => {
  it.each([
    ['The requester must not approve.', 'OPERATIVE'],
    ['FINANCE APPROVES AFTER REVIEW', 'OPERATIVE'],
    ['Records are retained for ten years.', 'OPERATIVE'],
    ['Submit no later than Friday please.', 'OPERATIVE'],
    ['This section describes the scope.', 'INFORMATIVE'],
    ['Roles', 'UNKNOWN'],
    ['Overview text', 'UNKNOWN'],
  ])('%j → %s', (text, hint) => {
    expect(operativeHint(text)).toBe(hint);
  });

  it('is versioned', () => {
    expect(SEGMENTER_VERSION).toBe('seg@1.0.0');
  });
});
