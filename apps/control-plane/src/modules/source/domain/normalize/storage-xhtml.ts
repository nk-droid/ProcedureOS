import { Tokenizer } from 'parse5';
import type { Token, TokenHandler } from 'parse5';
import type { BlockNode, InlineMark, InlineNode, ListItemNode, TableRowNode } from './ir.js';
import {
  BodyTooDeepError,
  MAX_BODY_DEPTH,
  safeName,
  SILENT_MACROS,
  TRANSCLUSION_MACROS,
  TRANSPARENT_MACROS,
} from './ir.js';

/**
 * Confluence storage format (XHTML) → the neutral tree (S04-DR-020, S04-DR-022). Parsing uses
 * parse5's HTML tokenizer only: it decodes entities and never runs, loads or resolves anything.
 * The tree is built here, XML-style, because storage format is XHTML: `<ri:page/>` and
 * `<ac:emoticon/>` are self-closing, and CDATA (code macro bodies) is text. Scripts and styles are
 * dropped. `[VERIFY: SPK-03]` The macro and `ac:adf-extension` mappings follow the documented
 * storage format; SPK-03 Q10 confirms them against a live page.
 */

type XText = { readonly kind: 'text'; text: string };
type XElement = {
  readonly kind: 'element';
  readonly name: string;
  readonly attrs: ReadonlyMap<string, string>;
  readonly children: XNode[];
  /** `/name[n]/…`: n counts same-name siblings, from 1. */
  readonly path: string;
};
type XNode = XText | XElement;

/** HTML elements that never have content, whether or not written self-closing. */
const VOID = new Set([
  'area',
  'base',
  'br',
  'col',
  'embed',
  'hr',
  'img',
  'input',
  'link',
  'meta',
  'source',
  'track',
  'wbr',
]);

/** Elements whose content is never block text. */
const DROPPED = new Set([
  'script',
  'style',
  'template',
  'noscript',
  'iframe',
  'object',
  'svg',
  'math',
  'title',
  'head',
]);

class TreeBuilder implements TokenHandler {
  readonly root: XElement = {
    kind: 'element',
    name: '#root',
    attrs: new Map(),
    children: [],
    path: '',
  };
  private readonly stack: XElement[] = [this.root];
  private readonly counts: Map<string, number>[] = [new Map<string, number>()];

  private get current(): XElement {
    return this.stack[this.stack.length - 1] ?? this.root;
  }

  onStartTag(token: Token.TagToken): void {
    const parent = this.current;
    const counts = this.counts[this.counts.length - 1] ?? new Map<string, number>();
    const index = (counts.get(token.tagName) ?? 0) + 1;
    counts.set(token.tagName, index);
    const element: XElement = {
      kind: 'element',
      name: token.tagName,
      attrs: new Map(token.attrs.map((attr) => [attr.name, attr.value])),
      children: [],
      path: `${parent.path}/${token.tagName}[${String(index)}]`,
    };
    parent.children.push(element);
    if (token.selfClosing || VOID.has(token.tagName)) return;
    if (this.stack.length > MAX_BODY_DEPTH) throw new BodyTooDeepError();
    this.stack.push(element);
    this.counts.push(new Map());
  }

  /** Closes the nearest open element of that name; a stray end tag is ignored. */
  onEndTag(token: Token.TagToken): void {
    for (let i = this.stack.length - 1; i > 0; i -= 1) {
      if (this.stack[i]?.name === token.tagName) {
        this.stack.length = i;
        this.counts.length = i;
        return;
      }
    }
  }

  private text(chars: string): void {
    const children = this.current.children;
    const last = children[children.length - 1];
    if (last?.kind === 'text') last.text += chars;
    else children.push({ kind: 'text', text: chars });
  }

  onCharacter(token: Token.CharacterToken): void {
    this.text(token.chars);
  }

  onWhitespaceCharacter(token: Token.CharacterToken): void {
    this.text(token.chars);
  }

  onNullCharacter(): void {
    // NUL is not text.
  }

  onComment(): void {
    // Comments are not content.
  }

  onDoctype(): void {
    // Not content.
  }

  onEof(): void {
    // The tree is complete.
  }
}

function parseTree(xhtml: string): XElement {
  const builder = new TreeBuilder();
  const tokenizer = new Tokenizer({}, builder);
  // Foreign-content mode makes CDATA sections text, as XHTML has them.
  tokenizer.inForeignNode = true;
  tokenizer.write(xhtml, true);
  return builder.root;
}

const isElement = (node: XNode): node is XElement => node.kind === 'element';

const childElements = (element: XElement, name?: string): XElement[] =>
  element.children.filter(
    (child): child is XElement => isElement(child) && (name === undefined || child.name === name),
  );

const firstChild = (element: XElement, name: string): XElement | undefined =>
  childElements(element, name)[0];

function textContent(node: XNode): string {
  if (node.kind === 'text') return node.text;
  if (DROPPED.has(node.name)) return '';
  return node.children.map(textContent).join('');
}

const attr = (element: XElement, name: string): string => element.attrs.get(name) ?? '';

const macroName = (element: XElement): string => attr(element, 'ac:name');

function parameter(macro: XElement, name: string): string {
  const match = childElements(macro, 'ac:parameter').find((p) => attr(p, 'ac:name') === name);
  return match === undefined ? '' : textContent(match);
}

const HEADINGS: Readonly<Record<string, number>> = { h1: 1, h2: 2, h3: 3, h4: 4, h5: 5, h6: 6 };
const PANEL_MACROS = new Set(['info', 'note', 'warning', 'tip', 'panel', 'success', 'error']);
const CODE_MACROS = new Set(['code', 'noformat']);
/** Macros that sit inside a line of text rather than forming a block. */
const INLINE_MACROS = new Set(['status', 'anchor']);
const GROUPS = new Set([
  'div',
  'section',
  'article',
  'header',
  'footer',
  'main',
  'aside',
  'ac:layout',
  'ac:layout-section',
  'ac:layout-cell',
]);
const BLOCKS = new Set([
  'p',
  'ul',
  'ol',
  'table',
  'blockquote',
  'pre',
  'hr',
  'ac:task-list',
  'ac:adf-extension',
  'ac:image',
  'img',
  ...Object.keys(HEADINGS),
  ...GROUPS,
]);
const MARKS: Readonly<Record<string, InlineMark['kind']>> = {
  strong: 'STRONG',
  b: 'STRONG',
  em: 'EM',
  i: 'EM',
  code: 'CODE',
};
const IMAGES = new Set(['ac:image', 'img']);

const isBlock = (node: XNode): node is XElement =>
  isElement(node) &&
  (BLOCKS.has(node.name) ||
    (node.name === 'ac:structured-macro' && !INLINE_MACROS.has(macroName(node))));

const isBlank = (node: XNode): boolean =>
  node.kind === 'text' ? node.text.trim() === '' : DROPPED.has(node.name);

class StorageReader {
  private depth = 0;

  private nest<T>(run: () => T): T {
    this.depth += 1;
    if (this.depth > MAX_BODY_DEPTH) throw new BodyTooDeepError();
    try {
      return run();
    } finally {
      this.depth -= 1;
    }
  }

  /** Block content; runs of inline content between blocks form implicit paragraphs. */
  blocks(nodes: readonly XNode[], path: string): BlockNode[] {
    return this.nest(() => {
      const out: BlockNode[] = [];
      let pending: XNode[] = [];
      const flush = () => {
        if (pending.some((node) => !isBlank(node))) {
          out.push({ t: 'paragraph', inlines: this.inlines(pending), path });
        }
        pending = [];
      };
      for (const node of nodes) {
        if (isElement(node) && DROPPED.has(node.name)) continue;
        if (isBlock(node)) {
          flush();
          out.push(...this.block(node));
        } else {
          pending.push(node);
        }
      }
      flush();
      return out;
    });
  }

  private block(element: XElement): BlockNode[] {
    const { name, path } = element;
    const level = HEADINGS[name];
    if (level !== undefined) {
      return [{ t: 'heading', level, inlines: this.inlines(element.children), path }];
    }
    if (GROUPS.has(name)) return [{ t: 'group', children: this.blocks(element.children, path) }];
    switch (name) {
      case 'p':
        return this.paragraph(element);
      case 'ul':
      case 'ol':
        return [{ t: 'list', itemKind: 'LIST_ITEM', items: this.listItems(element), path }];
      case 'table':
        return [{ t: 'table', rows: this.rows(element), path }];
      case 'blockquote':
        return [
          { t: 'container', kind: 'QUOTE', children: this.blocks(element.children, path), path },
        ];
      case 'pre':
        return [{ t: 'code', text: textContent(element), path }];
      case 'hr':
        return [{ t: 'rule', path }];
      case 'ac:task-list':
        return [{ t: 'list', itemKind: 'TASK_ITEM', items: this.tasks(element), path }];
      case 'ac:adf-extension':
        return this.adfExtension(element);
      case 'ac:structured-macro':
        return this.macro(element);
      case 'ac:image':
      case 'img':
        return [this.image([element], path)];
      default:
        return [{ t: 'group', children: this.blocks(element.children, path) }];
    }
  }

  /** A paragraph holding only images is a block image, as ADF `mediaSingle` is. */
  private paragraph(element: XElement): BlockNode[] {
    const significant = element.children.filter((child) => !isBlank(child));
    const images = significant.filter(
      (child): child is XElement => isElement(child) && IMAGES.has(child.name),
    );
    if (images.length > 0 && images.length === significant.length) {
      return [this.image(images, element.path)];
    }
    return [{ t: 'paragraph', inlines: this.inlines(element.children), path: element.path }];
  }

  private image(images: readonly XElement[], path: string): BlockNode {
    const text = images
      .map((image) => attr(image, image.name === 'img' ? 'alt' : 'ac:alt'))
      .filter((alt) => alt !== '')
      .join(' ');
    return { t: 'placeholder', code: 'IMAGE_ALT_TEXT_ONLY', nodeType: 'media', text, path };
  }

  private listItems(list: XElement): ListItemNode[] {
    return this.nest(() =>
      childElements(list, 'li').map((item) => ({
        children: this.blocks(item.children, item.path),
        path: item.path,
      })),
    );
  }

  private tasks(list: XElement): ListItemNode[] {
    return this.nest(() =>
      childElements(list, 'ac:task').map((task) => {
        const body = firstChild(task, 'ac:task-body');
        return {
          children: body === undefined ? [] : this.blocks(body.children, body.path),
          path: task.path,
        };
      }),
    );
  }

  private rows(table: XElement): TableRowNode[] {
    return this.nest(() => {
      const rows: XElement[] = [];
      for (const child of childElements(table)) {
        if (child.name === 'tr') rows.push(child);
        else if (['thead', 'tbody', 'tfoot'].includes(child.name))
          rows.push(...childElements(child, 'tr'));
      }
      return rows.map((row) => ({
        cells: childElements(row)
          .filter((cell) => cell.name === 'td' || cell.name === 'th')
          .map((cell) => this.blocks(cell.children, cell.path)),
        path: row.path,
      }));
    });
  }

  private macro(element: XElement): BlockNode[] {
    const name = macroName(element);
    const { path } = element;
    const body = firstChild(element, 'ac:rich-text-body');
    const bodyBlocks = () => (body === undefined ? [] : this.blocks(body.children, body.path));
    if (SILENT_MACROS.has(name)) return [];
    if (PANEL_MACROS.has(name))
      return [{ t: 'container', kind: 'PANEL', children: bodyBlocks(), path }];
    if (name === 'expand') {
      return [
        {
          t: 'container',
          kind: 'EXPAND',
          title: [{ t: 'text', text: parameter(element, 'title'), marks: [] }],
          children: bodyBlocks(),
          path,
        },
      ];
    }
    if (CODE_MACROS.has(name)) {
      const code = firstChild(element, 'ac:plain-text-body');
      return [{ t: 'code', text: code === undefined ? '' : textContent(code), path }];
    }
    if (body !== undefined && TRANSPARENT_MACROS.has(name))
      return [{ t: 'group', children: bodyBlocks() }];
    return [
      {
        t: 'placeholder',
        code: TRANSCLUSION_MACROS.has(name)
          ? 'TRANSCLUSION_NOT_EXPANDED'
          : 'SOURCE_CONTENT_UNSUPPORTED',
        nodeType: body === undefined ? 'extension' : 'bodiedExtension',
        macroName: safeName(name),
        path,
      },
    ];
  }

  /** Editor-native nodes stored as `ac:adf-extension` (decisions, new panels). */
  private adfExtension(element: XElement): BlockNode[] {
    const node = firstChild(element, 'ac:adf-node');
    const type = node === undefined ? '' : attr(node, 'type');
    const content = (holder: XElement) => {
      const inner = firstChild(holder, 'ac:adf-content');
      return inner === undefined ? [] : inner.children;
    };
    if (node !== undefined && type === 'panel') {
      return [
        {
          t: 'container',
          kind: 'PANEL',
          children: this.blocks(content(node), node.path),
          path: element.path,
        },
      ];
    }
    if (node !== undefined && type === 'decision-list') {
      const items = this.nest(() =>
        childElements(node, 'ac:adf-node')
          .filter((item) => attr(item, 'type') === 'decision-item')
          .map((item) => ({
            children: [
              { t: 'paragraph' as const, inlines: this.inlines(content(item)), path: item.path },
            ],
            path: item.path,
          })),
      );
      return [{ t: 'list', itemKind: 'DECISION_ITEM', items, path: element.path }];
    }
    const fallback = firstChild(element, 'ac:adf-fallback');
    if (fallback !== undefined)
      return [{ t: 'group', children: this.blocks(fallback.children, fallback.path) }];
    return [
      {
        t: 'placeholder',
        code: 'SOURCE_CONTENT_UNSUPPORTED',
        nodeType: safeName(type === '' ? 'adf-extension' : type),
        path: element.path,
      },
    ];
  }

  inlines(nodes: readonly XNode[], marks: readonly InlineMark[] = []): InlineNode[] {
    return this.nest(() => nodes.flatMap((node) => this.inline(node, marks)));
  }

  private inline(node: XNode, marks: readonly InlineMark[]): InlineNode[] {
    if (node.kind === 'text') return [{ t: 'text', text: node.text, marks }];
    const { name } = node;
    if (DROPPED.has(name)) return [];
    const mark = MARKS[name];
    if (mark !== undefined) return this.inlines(node.children, [...marks, { kind: mark }]);
    switch (name) {
      case 'a': {
        const href = node.attrs.get('href');
        return this.inlines(
          node.children,
          href === undefined ? marks : [...marks, { kind: 'LINK', href }],
        );
      }
      case 'br':
        return [{ t: 'break' }];
      case 'ac:link':
        return this.link(node, marks);
      case 'ac:emoticon': {
        const text =
          attr(node, 'ac:emoji-fallback') ||
          attr(node, 'ac:emoji-shortname') ||
          (attr(node, 'ac:name') === '' ? '' : `:${attr(node, 'ac:name')}:`);
        return text === '' ? [] : [{ t: 'text', text, marks }];
      }
      case 'time': {
        const date = attr(node, 'datetime').slice(0, 10);
        return /^\d{4}-\d{2}-\d{2}$/.test(date) ? [{ t: 'text', text: date, marks }] : [];
      }
      case 'ac:structured-macro': {
        const macro = macroName(node);
        if (macro === 'status') return [{ t: 'status', text: parameter(node, 'title') }];
        if (SILENT_MACROS.has(macro)) return [];
        return [
          {
            t: 'warning',
            code: TRANSCLUSION_MACROS.has(macro)
              ? 'TRANSCLUSION_NOT_EXPANDED'
              : 'SOURCE_CONTENT_UNSUPPORTED',
            detail: safeName(macro),
          },
        ];
      }
      case 'ac:image':
      case 'img':
        return [{ t: 'warning', code: 'IMAGE_ALT_TEXT_ONLY', detail: 'media' }];
      case 'ac:placeholder':
      case 'ac:parameter':
        return [];
      case 'ac:inline-comment-marker':
        return this.inlines(node.children, marks);
      default:
        if (name.startsWith('ri:')) return [];
        if (name.startsWith('ac:')) {
          return [{ t: 'warning', code: 'SOURCE_CONTENT_UNSUPPORTED', detail: safeName(name) }];
        }
        return this.inlines(node.children, marks);
    }
  }

  /** Links to users render `@mention`; links to pages and files keep only their visible text. */
  private link(link: XElement, marks: readonly InlineMark[]): InlineNode[] {
    if (firstChild(link, 'ri:user') !== undefined) return [{ t: 'mention' }];
    const plain = firstChild(link, 'ac:plain-text-link-body');
    if (plain !== undefined) return [{ t: 'text', text: textContent(plain), marks }];
    const body = firstChild(link, 'ac:link-body');
    if (body !== undefined) return this.inlines(body.children, marks);
    const page = firstChild(link, 'ri:page');
    const file = firstChild(link, 'ri:attachment');
    const text =
      page !== undefined
        ? attr(page, 'ri:content-title')
        : file !== undefined
          ? attr(file, 'ri:filename')
          : '';
    return text === '' ? [] : [{ t: 'text', text, marks }];
  }
}

/** Reads a storage-format body. Throws {@link BodyTooDeepError}. */
export function readStorage(xhtml: string): BlockNode[] {
  const root = parseTree(xhtml);
  return new StorageReader().blocks(root.children, '');
}
