import { CLAUSE_ANCHOR_MAX_LENGTH } from '@procedureos/contracts';
import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { normalizeBody } from '../normalize/block-model.js';
import { compileClauseIdPattern } from './clause-id.js';
import { segment } from './segmenter.js';

/**
 * Segmentation invariants (T04-006): each block is in at most one clause, anchors are unique and
 * well-formed, spans point back into block text, and the result is deterministic.
 */

const id = fc.oneof(
  fc.constant(''),
  fc.constantFrom('SQ-1 ', '[SQ-1.1] ', 'SQ-1.1: ', '4.2 ', 'QS-7.1a ', 'LM-2.2 '),
);
const words = fc.array(
  fc.constantFrom('must', 'record', 'the', 'line', 'Scope', 'é', '😀', '.', 'SQ-9.9'),
  { minLength: 1, maxLength: 6 },
);
const line = fc.tuple(id, words).map(([prefix, w]) => `${prefix}${w.join(' ')}`);
const para = line.map((text) => ({ type: 'paragraph', content: [{ type: 'text', text }] }));
const heading = fc.tuple(fc.integer({ min: 1, max: 4 }), line).map(([level, text]) => ({
  type: 'heading',
  attrs: { level },
  content: [{ type: 'text', text }],
}));
const { list } = fc.letrec<{ list: unknown }>((tie) => ({
  list: fc.record({
    type: fc.constant('bulletList'),
    content: fc.array(
      fc
        .tuple(para, fc.option(tie('list'), { freq: 3, depthSize: 'small' }))
        .map(([first, nested]) => ({
          type: 'listItem',
          content: nested === null ? [first] : [first, nested],
        })),
      { minLength: 1, maxLength: 3 },
    ),
  }),
}));
const table = fc.array(fc.tuple(line, line), { minLength: 1, maxLength: 3 }).map((rows) => ({
  type: 'table',
  content: rows.map((cells) => ({
    type: 'tableRow',
    content: cells.map((text) => ({
      type: 'tableCell',
      content: [{ type: 'paragraph', content: [{ type: 'text', text }] }],
    })),
  })),
}));
const document = fc
  .array(fc.oneof(para, heading, list, table, fc.constant({ type: 'rule' })), { maxLength: 20 })
  .map((content) => ({ type: 'doc', version: 1, content }));

const compiled = compileClauseIdPattern();
if (!compiled.ok) throw new Error('default pattern invalid');
const { matcher } = compiled;

describe('segmentation properties', () => {
  it('assigns each block to at most one clause, with unique anchors and faithful spans', () => {
    fc.assert(
      fc.property(document, (doc) => {
        const normalized = normalizeBody({ format: 'ADF', document: doc });
        if (!normalized.ok) throw new Error(normalized.failure.kind);
        const first = segment(normalized.model, matcher);
        expect(segment(structuredClone(normalized.model), matcher)).toEqual(first);
        if (!first.ok) throw new Error(first.failure.kind);
        const texts = new Map(normalized.model.blocks.map((b) => [b.blockId, b.text]));
        const owners = first.clauses.flatMap((c) => c.blockIds);
        expect(new Set(owners).size).toBe(owners.length);
        const anchors = first.clauses.map((c) => c.anchor);
        expect(new Set(anchors).size).toBe(anchors.length);
        for (const c of first.clauses) {
          expect(c.anchor).toMatch(/^(id|h):/);
          expect(c.anchor.length).toBeLessThanOrEqual(CLAUSE_ANCHOR_MAX_LENGTH);
          expect(c.seq).toBe(first.clauses.indexOf(c) + 1);
          for (const s of c.spans) {
            const slice = texts.get(s.blockId)?.slice(s.charStart, s.charEnd);
            expect(c.text.slice(s.clauseOffset, s.clauseOffset + s.charEnd - s.charStart)).toBe(
              slice,
            );
          }
        }
      }),
      { numRuns: 500 },
    );
  });
});
