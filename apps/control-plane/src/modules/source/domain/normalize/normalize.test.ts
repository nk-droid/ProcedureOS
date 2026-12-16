import { SourceBlockModel } from '@procedureos/contracts';
import type { SourceBlock, SourceBlockModel as Model } from '@procedureos/contracts';
import { describe, expect, it } from 'vitest';
import {
  NORTHSTAR_SOP_ADF,
  NORTHSTAR_SOP_STORAGE,
  NORTHSTAR_TITLE,
} from '../../__tests__/fixtures/northstar-sop.js';
import { normalizeBody, safeHref } from './block-model.js';
import type { NormalizeResult } from './block-model.js';

/** T04-005: ADF and storage bodies → `SourceBlockModel` (S04-DR-020 – S04-DR-024). */

const doc = (...content: unknown[]) => ({ type: 'doc', version: 1, content });
const para = (...content: unknown[]) => ({ type: 'paragraph', content });
const text = (value: string, marks?: unknown[]) =>
  marks === undefined ? { type: 'text', text: value } : { type: 'text', text: value, marks };
const heading = (level: number, value: string) => ({
  type: 'heading',
  attrs: { level },
  content: [text(value)],
});
const bullet = (...items: unknown[][]) => ({
  type: 'bulletList',
  content: items.map((content) => ({ type: 'listItem', content })),
});

function ok(result: NormalizeResult) {
  if (!result.ok) throw new Error(`normalization failed: ${result.failure.kind}`);
  expect(SourceBlockModel.safeParse(result.model).success).toBe(true);
  return result;
}

const adf = (document: unknown) => ok(normalizeBody({ format: 'ADF', document }));
const storage = (xhtml: string) => ok(normalizeBody({ format: 'STORAGE', xhtml }));
const texts = (model: Model) => model.blocks.map((b) => b.text);

/** One line per block, for the golden file. */
function render(model: Model): string {
  const line = (b: SourceBlock) =>
    [
      b.blockId,
      b.level === undefined ? b.kind : `${b.kind}${String(b.level)}`,
      b.listPath === undefined ? '' : `list=${b.listPath.join('.')}`,
      b.table === undefined ? '' : `table=${String(b.table.tableIndex)}:${String(b.table.row)}`,
      `[${b.headingPath.join(' > ')}]`,
      JSON.stringify(b.text),
      (b.marks ?? [])
        .map(
          (m) =>
            `${m.kind}@${String(m.start)}-${String(m.end)}${m.href === undefined ? '' : `=${m.href}`}`,
        )
        .join(','),
      b.unsupported === undefined
        ? ''
        : `unsupported=${b.unsupported.macroName ?? b.unsupported.nodeType}`,
    ]
      .filter((part) => part !== '')
      .join(' ');
  return `${model.blocks.map(line).join('\n')}\n`;
}

const withoutPaths = (model: Model) => model.blocks.map(({ sourcePath: _, ...rest }) => rest);

describe('Northstar SOP (golden, SPK-03 parity)', () => {
  const fromAdf = adf(NORTHSTAR_SOP_ADF);
  const fromStorage = storage(NORTHSTAR_SOP_STORAGE);

  it('matches the golden block list', async () => {
    expect(fromAdf.model.normalizerVersion).toBe('norm@1.0.0');
    await expect(render(fromAdf.model)).toMatchFileSnapshot(
      './__golden__/northstar-sop.blocks.txt',
    );
  });

  it('yields the same blocks, heading paths and warnings from ADF and storage format', () => {
    expect(fromStorage.model.bodyFormat).toBe('STORAGE');
    expect(withoutPaths(fromStorage.model)).toEqual(withoutPaths(fromAdf.model));
    expect(fromStorage.warnings).toEqual(fromAdf.warnings);
  });

  it('drops anchor macros silently and reports the table-of-contents macro by name only', () => {
    expect(fromAdf.warnings).toEqual([
      { code: 'SOURCE_CONTENT_UNSUPPORTED', blockId: expect.any(String) as string, detail: 'toc' },
    ]);
    expect(fromAdf.model.blocks.filter((b) => b.text.includes('anchor'))).toEqual([]);
  });

  it('keeps heading paths outermost first and never includes a heading in its own path', () => {
    const scope = fromAdf.model.blocks.find((b) => b.text.startsWith('Qualification applies'));
    expect(scope?.headingPath).toEqual([
      NORTHSTAR_TITLE,
      '1 Scope',
      '[SQ-1.1] Qualification scope',
    ]);
    const h4 = fromAdf.model.blocks.find((b) => b.text === '[SQ-4.3.1] Applicable findings');
    expect(h4).toMatchObject({ kind: 'HEADING', level: 4 });
    expect(h4?.headingPath).toEqual([NORTHSTAR_TITLE, '4 Quality context', '[SQ-4.3] Findings']);
  });
});

describe('structure', () => {
  it('numbers blocks by position and drops empty paragraphs without leaving gaps', () => {
    const { model } = adf(
      doc(para(text('One')), para(), para(text(' \u00a0\u200b ')), para(text('Two'))),
    );
    expect(model.blocks.map((b) => [b.blockId, b.text])).toEqual([
      ['b1', 'One'],
      ['b2', 'Two'],
    ]);
  });

  it('nests list items more than six levels deep with list paths', () => {
    let list: unknown = bullet([para(text('level 8'))]);
    for (let level = 7; level >= 1; level -= 1)
      list = bullet([para(text(`level ${String(level)}`)), list]);
    const { model } = adf(doc(list));
    expect(model.blocks.map((b) => b.blockId)).toEqual([
      'b1.1',
      'b1.1.1',
      'b1.1.1.1',
      'b1.1.1.1.1',
      'b1.1.1.1.1.1',
      'b1.1.1.1.1.1.1',
      'b1.1.1.1.1.1.1.1',
      'b1.1.1.1.1.1.1.1.1',
    ]);
    expect(model.blocks.at(-1)).toMatchObject({
      kind: 'LIST_ITEM',
      listPath: [1, 1, 1, 1, 1, 1, 1, 1],
    });
  });

  it('refuses nesting deeper than block IDs can carry', () => {
    let list: unknown = bullet([para(text('deep'))]);
    for (let level = 0; level < 40; level += 1) list = bullet([para(text('x')), list]);
    expect(normalizeBody({ format: 'ADF', document: doc(list) })).toEqual({
      ok: false,
      failure: { kind: 'INVALID_BODY', reason: 'TOO_DEEP' },
    });
  });

  it('renders merged cells as the cells present and drops all-empty rows', () => {
    const { model } = storage(
      '<table><tbody><tr><th colspan="2">Merged</th><th>C</th></tr>' +
        '<tr><td></td><td> </td><td></td></tr><tr><td rowspan="2">R</td><td>x</td><td>y</td></tr>' +
        '<tr><td>z</td><td></td></tr></tbody></table>',
    );
    expect(model.blocks.map((b) => [b.blockId, b.text, b.table])).toEqual([
      ['b1.1', 'Merged | C', { tableIndex: 1, row: 1 }],
      ['b1.2', 'R | x | y', { tableIndex: 1, row: 2 }],
      ['b1.3', 'z |', { tableIndex: 1, row: 3 }],
    ]);
  });

  it('gives panel, quote and expand content their container kind', () => {
    const { model } = adf(
      doc(
        { type: 'panel', attrs: { panelType: 'warning' }, content: [para(text('Careful'))] },
        { type: 'blockquote', content: [para(text('Quoted'))] },
        { type: 'expand', attrs: { title: 'More' }, content: [heading(2, 'Inner')] },
        { type: 'rule' },
      ),
    );
    expect(model.blocks.map((b) => [b.blockId, b.kind, b.text])).toEqual([
      ['b1.1', 'PANEL', 'Careful'],
      ['b2.1', 'QUOTE', 'Quoted'],
      ['b3', 'EXPAND', 'More'],
      ['b3.1', 'EXPAND', 'Inner'],
      ['b4', 'RULE', ''],
    ]);
    expect(model.blocks.every((b) => b.headingPath.length === 0)).toBe(true);
  });

  it('fails with SOURCE_TOO_LARGE above 5,000 blocks', () => {
    const many = Array.from({ length: 5001 }, (_, i) => para(text(`p${String(i)}`)));
    expect(normalizeBody({ format: 'ADF', document: doc(...many) })).toEqual({
      ok: false,
      failure: { kind: 'SOURCE_TOO_LARGE', limit: 'blocks' },
    });
    expect(adf(doc(...many.slice(0, 5000))).model.blocks).toHaveLength(5000);
  });

  it('refuses a body that is not an ADF document', () => {
    for (const document of [null, [], { type: 'paragraph' }, { type: 'doc' }]) {
      expect(normalizeBody({ format: 'ADF', document })).toEqual({
        ok: false,
        failure: { kind: 'INVALID_BODY', reason: 'NOT_A_DOCUMENT' },
      });
    }
  });
});

describe('unsupported content (S04-DR-022)', () => {
  it('turns macros into placeholders named by macro only, and never descends into them', () => {
    const { model, warnings } = adf(
      doc(
        {
          type: 'bodiedExtension',
          attrs: { extensionKey: 'details' },
          content: [para(text('secret body'))],
        },
        { type: 'extension', attrs: { extensionKey: 'include', parameters: { page: 'Other' } } },
        { type: 'mediaSingle', content: [{ type: 'media', attrs: { alt: 'Wiring diagram' } }] },
        { type: 'someFutureNode', content: [para(text('hidden'))] },
      ),
    );
    expect(texts(model)).toEqual(['', '', 'Wiring diagram', '']);
    expect(model.blocks.map((b) => b.unsupported)).toEqual([
      { nodeType: 'bodiedExtension', macroName: 'details' },
      { nodeType: 'extension', macroName: 'include' },
      { nodeType: 'media' },
      { nodeType: 'someFutureNode' },
    ]);
    expect(warnings).toEqual([
      { code: 'SOURCE_CONTENT_UNSUPPORTED', blockId: 'b1', detail: 'details' },
      { code: 'TRANSCLUSION_NOT_EXPANDED', blockId: 'b2', detail: 'include' },
      { code: 'IMAGE_ALT_TEXT_ONLY', blockId: 'b3', detail: 'media' },
      { code: 'SOURCE_CONTENT_UNSUPPORTED', blockId: 'b4', detail: 'someFutureNode' },
    ]);
  });

  it('reports inline macros against their block and keeps the text around them', () => {
    const { model, warnings } = storage(
      '<p>Before <ac:structured-macro ac:name="jira"><ac:parameter ac:name="key">QR-1</ac:parameter></ac:structured-macro> after <ac:structured-macro ac:name="excerpt-include" /></p>',
    );
    expect(texts(model)).toEqual(['Before after']);
    expect(warnings).toEqual([
      { code: 'SOURCE_CONTENT_UNSUPPORTED', blockId: 'b1', detail: 'jira' },
      { code: 'TRANSCLUSION_NOT_EXPANDED', blockId: 'b1', detail: 'excerpt-include' },
    ]);
  });
});

describe('storage format parsing is inert', () => {
  it('drops scripts, styles, event handlers and unsafe link schemes', () => {
    const { model } = storage(
      '<script>alert(1)</script><style>p{}</style><p onclick="alert(2)">Safe <a href="javascript:alert(3)">click</a>' +
        ' <a href="https://example.invalid/x">ok</a> <a href="mailto:qa@example.invalid">mail</a>' +
        ' <a href="data:text/html,x">data</a> <a href="HTTP://example.invalid/y">up</a></p>',
    );
    expect(texts(model)).toEqual(['Safe click ok mail data up']);
    expect(model.blocks[0]?.marks).toEqual([
      { start: 11, end: 13, kind: 'LINK', href: 'https://example.invalid/x' },
      { start: 14, end: 18, kind: 'LINK', href: 'mailto:qa@example.invalid' },
      { start: 24, end: 26, kind: 'LINK', href: 'HTTP://example.invalid/y' },
    ]);
  });

  it('honours self-closing XHTML elements and reads CDATA as text', () => {
    const { model } = storage(
      '<p><ac:link><ri:page ri:content-title="Torque guide" /></ac:link> then <ac:emoticon ac:name="smile" /> done</p>' +
        '<ac:structured-macro ac:name="code"><ac:plain-text-body><![CDATA[if (a < b) { run(); }]]></ac:plain-text-body></ac:structured-macro>',
    );
    expect(model.blocks.map((b) => [b.kind, b.text])).toEqual([
      ['PARAGRAPH', 'Torque guide then :smile: done'],
      ['CODE', 'if (a < b) { run(); }'],
    ]);
  });

  it('reads tasks, decisions stored as ADF extensions, and implicit paragraphs in list items', () => {
    const { model } = storage(
      '<ul><li>Top <strong>item</strong><ul><li><p>child</p></li></ul></li></ul>' +
        '<ac:task-list><ac:task><ac:task-id>1</ac:task-id><ac:task-status>complete</ac:task-status><ac:task-body>Do it</ac:task-body></ac:task></ac:task-list>' +
        '<ac:adf-extension><ac:adf-node type="decision-list"><ac:adf-node type="decision-item"><ac:adf-content>Ship v1</ac:adf-content></ac:adf-node></ac:adf-node></ac:adf-extension>',
    );
    expect(model.blocks.map((b) => [b.blockId, b.kind, b.text, b.listPath])).toEqual([
      ['b1.1', 'LIST_ITEM', 'Top item', [1]],
      ['b1.1.1', 'LIST_ITEM', 'child', [1, 1]],
      ['b2.1', 'TASK_ITEM', 'Do it', [1]],
      ['b3.1', 'DECISION_ITEM', 'Ship v1', [1]],
    ]);
  });
});

describe('text and marks', () => {
  it('keeps emoji, RTL text and surrogate pairs, with UTF-16 offsets after them', () => {
    const { model } = adf(
      doc(para(text('😀 שלום '), text('bold', [{ type: 'strong' }]), text(' 𝒳'))),
    );
    const block = model.blocks[0];
    expect(block?.text).toBe('😀 שלום bold 𝒳');
    expect(block?.marks).toEqual([{ start: 8, end: 12, kind: 'STRONG' }]);
    expect(block?.text.slice(8, 12)).toBe('bold');
  });

  it('renders mentions without names, statuses, dates and emoji fallbacks', () => {
    const { model } = adf(
      doc(
        para(
          { type: 'mention', attrs: { id: '557058:someone', text: '@Real Name' } },
          text(' set '),
          { type: 'status', attrs: { text: 'DONE' } },
          text(' on '),
          { type: 'date', attrs: { timestamp: '1765497600000' } },
          { type: 'emoji', attrs: { shortName: ':tada:' } },
        ),
      ),
    );
    expect(model.blocks[0]).toMatchObject({
      text: '@mention set DONE on 2025-12-12:tada:',
      marks: [
        { start: 0, end: 8, kind: 'MENTION' },
        { start: 13, end: 17, kind: 'STATUS' },
      ],
    });
  });

  it('merges touching marks of one kind so representations split text alike', () => {
    const { model } = adf(
      doc(para(text('ab', [{ type: 'strong' }]), text('cd', [{ type: 'strong' }, { type: 'em' }]))),
    );
    expect(model.blocks[0]?.marks).toEqual([
      { start: 0, end: 4, kind: 'STRONG' },
      { start: 2, end: 4, kind: 'EM' },
    ]);
  });
});

describe('safeHref (S04-DR-024)', () => {
  it.each([
    ['https://example.invalid/a', 'https://example.invalid/a'],
    [' http://example.invalid ', 'http://example.invalid'],
    ['mailto:qa@example.invalid', 'mailto:qa@example.invalid'],
    ['javascript:alert(1)', undefined],
    ['ftp://example.invalid', undefined],
    ['/relative/page', undefined],
    ['https://example.invalid/\u0000', undefined],
    ['https://example.invalid/\uD800', undefined],
  ])('%j → %j', (href, expected) => {
    expect(safeHref(href)).toBe(expected);
  });
});
