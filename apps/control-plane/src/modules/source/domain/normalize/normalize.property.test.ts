import { SourceBlockModel, sha256Canonical, sha256Of } from '@procedureos/contracts';
import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { normalizeBody } from './block-model.js';
import { looseText } from './text.js';

/**
 * S04-AC-006 (≥ 500 cases): random ADF documents normalize identically twice and hash alike;
 * whitespace-only variations give equal loose hashes. Every model is a valid contract value with
 * normalized text and in-range marks.
 */

const PIECES = [
  'a',
  'Z',
  'é',
  'e\u0301',
  '\u1100\u1161',
  'Ω',
  'ß',
  '😀',
  '👍🏽',
  'שלום',
  'مرحبا',
  '.',
  ',',
  '!',
  '-',
  '7',
  ' ',
  '  ',
  '\t',
  '\n',
  '\u00a0',
  '\u200b',
  '\u200d',
  '\ufeff',
  '\u3000',
];
const piece = fc.constantFrom(...PIECES);
const textValue = fc.oneof(
  fc.array(piece, { maxLength: 12 }).map((parts) => parts.join('')),
  fc.string({ unit: 'binary', maxLength: 12 }),
);

const mark = fc.constantFrom(
  { type: 'strong' },
  { type: 'em' },
  { type: 'code' },
  { type: 'underline' },
  { type: 'link', attrs: { href: 'https://example.invalid/a' } },
  { type: 'link', attrs: { href: 'javascript:alert(1)' } },
  { type: 'link', attrs: { href: 'mailto:qa@example.invalid' } },
);

const inline = fc.oneof(
  {
    weight: 6,
    arbitrary: fc.record({
      type: fc.constant('text'),
      text: textValue,
      marks: fc.uniqueArray(mark, { maxLength: 2, selector: (m) => m.type }),
    }),
  },
  { weight: 1, arbitrary: fc.constant({ type: 'hardBreak' }) },
  { weight: 1, arbitrary: fc.constant({ type: 'mention', attrs: { id: '557058:x', text: '@X' } }) },
  {
    weight: 1,
    arbitrary: fc.record({ type: fc.constant('status'), attrs: fc.record({ text: textValue }) }),
  },
  {
    weight: 1,
    arbitrary: fc.constant({ type: 'inlineExtension', attrs: { extensionKey: 'jira' } }),
  },
);
const inlines = fc.array(inline, { maxLength: 5 });

const { block } = fc.letrec<{ block: unknown }>((tie) => ({
  block: fc.oneof(
    { depthSize: 'small', withCrossShrink: true },
    fc.record({ type: fc.constant('paragraph'), content: inlines }),
    fc.record({
      type: fc.constant('heading'),
      attrs: fc.record({ level: fc.integer({ min: 0, max: 7 }) }),
      content: inlines,
    }),
    fc.record({
      type: fc.constant('codeBlock'),
      content: fc.array(fc.record({ type: fc.constant('text'), text: textValue }), {
        maxLength: 2,
      }),
    }),
    fc.constant({ type: 'rule' }),
    fc.constant({ type: 'extension', attrs: { extensionKey: 'toc' } }),
    fc.record({
      type: fc.constantFrom('bulletList', 'orderedList'),
      content: fc.array(
        fc.record({
          type: fc.constant('listItem'),
          content: fc.array(tie('block'), { maxLength: 3 }),
        }),
        { maxLength: 3 },
      ),
    }),
    fc.record({
      type: fc.constant('table'),
      content: fc.array(
        fc.record({
          type: fc.constant('tableRow'),
          content: fc.array(
            fc.record({
              type: fc.constant('tableCell'),
              content: fc.array(tie('block'), { maxLength: 2 }),
            }),
            { maxLength: 3 },
          ),
        }),
        { maxLength: 3 },
      ),
    }),
    fc.record({
      type: fc.constantFrom('panel', 'blockquote'),
      content: fc.array(tie('block'), { maxLength: 3 }),
    }),
  ),
}));

const document = fc.record({
  type: fc.constant('doc'),
  version: fc.constant(1),
  content: fc.array(block, { maxLength: 8 }),
});

/** Inserts whitespace and zero-width characters between the code points of every text node. */
function vary(node: unknown, spaces: readonly string[]): unknown {
  let n = 0;
  const walk = (value: unknown): unknown => {
    if (Array.isArray(value)) return value.map(walk);
    if (typeof value !== 'object' || value === null) return value;
    const entries = Object.entries(value).map(([key, v]): [string, unknown] => {
      if (
        key === 'text' &&
        typeof v === 'string' &&
        (value as { type?: unknown }).type === 'text'
      ) {
        return [
          key,
          Array.from(v)
            .map((ch) => `${ch}${spaces[(n += 1) % spaces.length] ?? ''}`)
            .join(''),
        ];
      }
      return [key, walk(v)];
    });
    return Object.fromEntries(entries);
  };
  return walk(node);
}

function normalized(doc: unknown) {
  const result = normalizeBody({ format: 'ADF', document: doc });
  if (!result.ok) throw new Error(result.failure.kind);
  return result;
}

const ZERO_WIDTH = /[\u200b-\u200d\ufeff]/;

describe('normalization properties (S04-AC-006, S04-DR-021, S04-DR-023, S04-DR-036)', () => {
  it('is deterministic and hash-stable, and yields valid normalized models', () => {
    fc.assert(
      fc.property(document, (doc) => {
        const first = normalized(doc);
        const second = normalized(structuredClone(doc));
        expect(second).toEqual(first);
        expect(sha256Canonical(second.model)).toBe(sha256Canonical(first.model));
        expect(SourceBlockModel.safeParse(first.model).success).toBe(true);
        for (const b of first.model.blocks) {
          expect(b.text).toBe(b.text.normalize('NFC'));
          expect(b.text).toBe(b.text.trim());
          expect(b.text).not.toMatch(ZERO_WIDTH);
          expect(b.text).not.toMatch(/\s{2}|[^\S ]/);
          for (const m of b.marks ?? []) expect(m.end).toBeLessThanOrEqual(b.text.length);
          const links = (b.marks ?? []).filter((m) => m.kind === 'LINK');
          for (const m of links) expect(m.href).toMatch(/^(https|mailto):/);
        }
      }),
      { numRuns: 500 },
    );
  });

  it('gives whitespace-only variations the same blocks and loose hashes', () => {
    const spacing = fc.array(fc.constantFrom('', '', ' ', '\u00a0', '\t\n', '\u200b', '\u3000 '), {
      minLength: 1,
      maxLength: 5,
    });
    fc.assert(
      fc.property(document, spacing, (doc, spaces) => {
        const base = normalized(doc).model.blocks;
        const varied = normalized(vary(doc, spaces)).model.blocks;
        const loose = (blocks: typeof base) =>
          blocks.filter((b) => b.text !== '').map((b) => [b.kind, sha256Of(looseText(b.text))]);
        expect(loose(varied)).toEqual(loose(base));
      }),
      { numRuns: 500 },
    );
  });
});
