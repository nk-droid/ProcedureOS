import { SNAPSHOT_WARNINGS_MAX, SOURCE_LIMITS } from '@procedureos/contracts';
import type {
  SnapshotWarning,
  SnapshotWarningCode,
  SourceBlock,
  SourceBlockModel,
} from '@procedureos/contracts';
import { readAdf } from './adf.js';
import type { BlockNode, ContainerKind, InlineNode, ListItemKind, ListItemNode } from './ir.js';
import { BodyTooDeepError } from './ir.js';
import { readStorage } from './storage-xhtml.js';
import type { RawMark } from './text.js';
import { normalizeText } from './text.js';
import { NORMALIZER_VERSION } from './version.js';

/**
 * Source body → `SourceBlockModel` (S04-DR-020 – S04-DR-024). Pure and deterministic: the same body
 * and normalizer version always give the same blocks and warnings.
 *
 * Block IDs are `b` plus 1-based positions among the blocks a container emits: top-level blocks are
 * `b1`, `b2`, …; list items, table rows and the children of panels, quotes and expands are numbered
 * under their container (`b3.2`, nested items `b3.2.1`). Nodes that emit nothing take no number.
 * Headings inside containers are container text and do not change heading paths. Table rows are
 * one block each, cells joined by ` | `; a list item's non-list content is its text and nested
 * lists are child items.
 */

export type NormalizeInput =
  | { readonly format: 'ADF'; readonly document: unknown }
  | { readonly format: 'STORAGE'; readonly xhtml: string };

export type NormalizeFailure =
  | { readonly kind: 'SOURCE_TOO_LARGE'; readonly limit: 'blocks' }
  /** Not an ADF document, or nested deeper than any editor produces. */
  | { readonly kind: 'INVALID_BODY'; readonly reason: 'NOT_A_DOCUMENT' | 'TOO_DEEP' };

export type NormalizeResult =
  | {
      readonly ok: true;
      readonly model: SourceBlockModel;
      readonly warnings: readonly SnapshotWarning[];
    }
  | { readonly ok: false; readonly failure: NormalizeFailure };

/** Block IDs carry at most 32 levels (`SOURCE_BLOCK_ID_PATTERN`). */
const MAX_ID_LEVELS = 32;
const SOURCE_PATH_MAX = 4096;
const LINK_SCHEME = /^(https?|mailto):/i;
const LONE_SURROGATE = /[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/;
function hasControl(text: string): boolean {
  for (let i = 0; i < text.length; i += 1) {
    const code = text.charCodeAt(i);
    if (code < 0x20 || code === 0x7f) return true;
  }
  return false;
}

class TooLargeError extends Error {}

/** `href` if it is an http, https or mailto link (S04-DR-024); nothing is dereferenced. */
export function safeHref(href: string | undefined): string | undefined {
  if (href === undefined) return undefined;
  const trimmed = href.trim();
  if (
    trimmed.length > 2048 ||
    hasControl(trimmed) ||
    LONE_SURROGATE.test(trimmed) ||
    !LINK_SCHEME.test(trimmed)
  ) {
    return undefined;
  }
  return trimmed;
}

/** Raw text and marks gathered from inline content before normalization. */
class TextBuffer {
  private readonly parts: string[] = [];
  private length = 0;
  readonly marks: RawMark[] = [];
  readonly warnings: { code: SnapshotWarningCode; detail: string }[] = [];

  get size(): number {
    return this.length;
  }

  get raw(): string {
    return this.parts.join('');
  }

  append(text: string): void {
    this.parts.push(text);
    this.length += text.length;
  }

  private marked(text: string, kind: RawMark['kind'], href?: string): void {
    const start = this.length;
    this.append(text);
    const end = this.length;
    this.marks.push(href === undefined ? { start, end, kind } : { start, end, kind, href });
  }

  inlines(nodes: readonly InlineNode[]): void {
    for (const node of nodes) {
      switch (node.t) {
        case 'text': {
          const start = this.length;
          this.append(node.text);
          for (const mark of node.marks) {
            if (mark.kind !== 'LINK') {
              this.marks.push({ start, end: this.length, kind: mark.kind });
              continue;
            }
            const href = safeHref(mark.href);
            if (href !== undefined)
              this.marks.push({ start, end: this.length, kind: 'LINK', href });
          }
          break;
        }
        case 'break':
          this.append(' ');
          break;
        case 'mention':
          this.marked('@mention', 'MENTION');
          break;
        case 'status':
          if (node.text.trim() !== '') this.marked(node.text, 'STATUS');
          break;
        case 'warning':
          this.warnings.push({ code: node.code, detail: node.detail });
          break;
      }
    }
  }
}

type Scope = { readonly prefix: string; next: number };

class Emitter {
  readonly blocks: SourceBlock[] = [];
  readonly warnings: SnapshotWarning[] = [];
  private readonly headings: { level: number; text: string }[] = [];
  private tables = 0;

  private idOf(scope: Scope, n: number): string {
    const id = scope.prefix === '' ? `b${String(n)}` : `${scope.prefix}.${String(n)}`;
    if (id.split('.').length > MAX_ID_LEVELS) throw new BodyTooDeepError();
    return id;
  }

  private headingPath(): string[] {
    return this.headings.map((h) => h.text.slice(0, SOURCE_LIMITS.clauseTextUnits));
  }

  private warn(code: SnapshotWarningCode, blockId: string | undefined, detail?: string): void {
    const warning: SnapshotWarning = { code };
    if (blockId !== undefined) warning.blockId = blockId;
    if (detail !== undefined) warning.detail = detail;
    this.warnings.push(warning);
  }

  private push(block: SourceBlock): void {
    if (this.blocks.length >= SOURCE_LIMITS.blocks) throw new TooLargeError();
    this.blocks.push(block);
  }

  /** Emits a text block from `buffer` unless its text is empty; inline warnings follow it. */
  private textBlock(
    buffer: TextBuffer,
    fields: Omit<SourceBlock, 'text' | 'marks' | 'headingPath'>,
  ): boolean {
    const { text, marks } = normalizeText(buffer.raw, buffer.marks);
    const emitted = text !== '';
    if (emitted) {
      const block: SourceBlock = { ...fields, headingPath: this.headingPath(), text };
      if (marks.length > 0) block.marks = [...marks];
      this.push(block);
    }
    for (const w of buffer.warnings)
      this.warn(w.code, emitted ? fields.blockId : undefined, w.detail);
    return emitted;
  }

  /** Emits `nodes` in `scope`; `container` is the kind of an enclosing panel, quote or expand. */
  sequence(nodes: readonly BlockNode[], scope: Scope, container?: ContainerKind): void {
    for (const node of nodes) {
      if (node.t === 'group') {
        this.sequence(node.children, scope, container);
        continue;
      }
      const n = scope.next + 1;
      scope.next = n;
      const before = this.blocks.length;
      this.node(node, this.idOf(scope, n), container);
      // A node that emitted nothing gives its number back.
      if (this.blocks.length === before) scope.next = n - 1;
    }
  }

  private node(
    node: Exclude<BlockNode, { t: 'group' }>,
    id: string,
    container: ContainerKind | undefined,
  ): void {
    const sourcePath = node.path.slice(0, SOURCE_PATH_MAX);
    switch (node.t) {
      case 'heading': {
        const buffer = new TextBuffer();
        buffer.inlines(node.inlines);
        if (container !== undefined) {
          this.textBlock(buffer, { blockId: id, kind: container, sourcePath });
          return;
        }
        const level = headingLevel(node.level);
        const { text } = normalizeText(buffer.raw);
        if (text === '') return;
        while ((this.headings.at(-1)?.level ?? 0) >= level) this.headings.pop();
        this.textBlock(buffer, { blockId: id, kind: 'HEADING', level, sourcePath });
        this.headings.push({ level, text });
        return;
      }
      case 'paragraph': {
        const buffer = new TextBuffer();
        buffer.inlines(node.inlines);
        this.textBlock(buffer, { blockId: id, kind: container ?? 'PARAGRAPH', sourcePath });
        return;
      }
      case 'code': {
        const buffer = new TextBuffer();
        buffer.append(node.text);
        this.textBlock(buffer, { blockId: id, kind: 'CODE', sourcePath });
        return;
      }
      case 'rule':
        this.push({
          blockId: id,
          kind: 'RULE',
          headingPath: this.headingPath(),
          text: '',
          sourcePath,
        });
        return;
      case 'placeholder': {
        const unsupported: NonNullable<SourceBlock['unsupported']> = { nodeType: node.nodeType };
        if (node.macroName !== undefined) unsupported.macroName = node.macroName;
        this.push({
          blockId: id,
          kind: 'MACRO_PLACEHOLDER',
          headingPath: this.headingPath(),
          text: node.text === undefined ? '' : normalizeText(node.text).text,
          sourcePath,
          unsupported,
        });
        this.warn(node.code, id, node.macroName ?? node.nodeType);
        return;
      }
      case 'container': {
        if (node.title !== undefined) {
          const buffer = new TextBuffer();
          buffer.inlines(node.title);
          this.textBlock(buffer, { blockId: id, kind: node.kind, sourcePath });
        }
        this.sequence(node.children, { prefix: id, next: 0 }, node.kind);
        return;
      }
      case 'list': {
        const scope: Scope = { prefix: id, next: 0 };
        for (const item of node.items) this.item(item, node.itemKind, scope, []);
        return;
      }
      case 'table':
        this.table(node.rows, id);
        return;
    }
  }

  /** A list item's own text, then its nested lists as child items. */
  private item(item: ListItemNode, kind: ListItemKind, scope: Scope, parentPath: number[]): void {
    const n = scope.next + 1;
    scope.next = n;
    const id = this.idOf(scope, n);
    const listPath = [...parentPath, n];
    const buffer = new TextBuffer();
    const nested: { kind: ListItemKind; items: readonly ListItemNode[] }[] = [];
    const placeholders: { code: SnapshotWarningCode; detail: string }[] = [];
    this.flatten(item.children, buffer, placeholders, nested);
    const emitted = this.textBlock(buffer, {
      blockId: id,
      kind,
      listPath,
      sourcePath: item.path.slice(0, SOURCE_PATH_MAX),
    });
    for (const p of placeholders) this.warn(p.code, emitted ? id : undefined, p.detail);
    const childScope: Scope = { prefix: id, next: 0 };
    for (const list of nested) {
      for (const child of list.items) this.item(child, list.kind, childScope, listPath);
    }
    if (!emitted && childScope.next === 0) scope.next = n - 1;
  }

  private table(
    rows: readonly { cells: readonly (readonly BlockNode[])[]; path: string }[],
    id: string,
  ): void {
    const tableIndex = this.tables + 1;
    const scope: Scope = { prefix: id, next: 0 };
    for (const row of rows) {
      const buffer = new TextBuffer();
      const placeholders: { code: SnapshotWarningCode; detail: string }[] = [];
      let anyText = false;
      for (const [index, cell] of row.cells.entries()) {
        if (index > 0) buffer.append(' | ');
        const start = buffer.size;
        this.flatten(cell, buffer, placeholders);
        anyText ||= normalizeText(buffer.raw.slice(start)).text !== '';
      }
      const r = scope.next + 1;
      const rowId = this.idOf(scope, r);
      // A row whose cells are all empty is dropped.
      const emitted =
        anyText &&
        this.textBlock(buffer, {
          blockId: rowId,
          kind: 'TABLE_ROW',
          table: { tableIndex, row: r },
          sourcePath: row.path.slice(0, SOURCE_PATH_MAX),
        });
      if (emitted) scope.next = r;
      for (const p of placeholders) this.warn(p.code, emitted ? rowId : undefined, p.detail);
    }
    if (scope.next > 0) this.tables = tableIndex;
  }

  /**
   * Appends the text of `nodes` to `buffer`, parts separated by a space. Nested lists go to
   * `nested` when given (list items), else their text is inlined (table cells). Placeholders
   * render nothing and are reported.
   */
  private flatten(
    nodes: readonly BlockNode[],
    buffer: TextBuffer,
    placeholders: { code: SnapshotWarningCode; detail: string }[],
    nested?: { kind: ListItemKind; items: readonly ListItemNode[] }[],
  ): void {
    for (const node of nodes) {
      switch (node.t) {
        case 'heading':
        case 'paragraph':
          buffer.append(' ');
          buffer.inlines(node.inlines);
          break;
        case 'code':
          buffer.append(` ${node.text}`);
          break;
        case 'rule':
          break;
        case 'placeholder':
          placeholders.push({ code: node.code, detail: node.macroName ?? node.nodeType });
          break;
        case 'group':
          this.flatten(node.children, buffer, placeholders, nested);
          break;
        case 'container':
          if (node.title !== undefined) {
            buffer.append(' ');
            buffer.inlines(node.title);
          }
          this.flatten(node.children, buffer, placeholders, nested);
          break;
        case 'list':
          if (nested !== undefined) {
            nested.push({ kind: node.itemKind, items: node.items });
          } else {
            for (const item of node.items) this.flatten(item.children, buffer, placeholders);
          }
          break;
        case 'table':
          for (const row of node.rows) {
            for (const cell of row.cells) this.flatten(cell, buffer, placeholders);
          }
          break;
      }
    }
  }
}

type HeadingLevel = NonNullable<SourceBlock['level']>;

/** ADF and HTML levels are 1–6; anything else is clamped. */
function headingLevel(level: number): HeadingLevel {
  const n = Number.isFinite(level) ? Math.trunc(level) : 1;
  return Math.min(6, Math.max(1, n)) as HeadingLevel;
}

/** Normalizes a decoded source body into the block model. */
export function normalizeBody(input: NormalizeInput): NormalizeResult {
  try {
    let tree: BlockNode[];
    if (input.format === 'ADF') {
      const parsed = readAdf(input.document);
      if (!parsed.ok)
        return { ok: false, failure: { kind: 'INVALID_BODY', reason: 'NOT_A_DOCUMENT' } };
      tree = parsed.blocks;
    } else {
      tree = readStorage(input.xhtml);
    }
    const emitter = new Emitter();
    emitter.sequence(tree, { prefix: '', next: 0 });
    return {
      ok: true,
      model: {
        normalizerVersion: NORMALIZER_VERSION,
        bodyFormat: input.format,
        blocks: emitter.blocks,
      },
      warnings: emitter.warnings.slice(0, SNAPSHOT_WARNINGS_MAX),
    };
  } catch (error) {
    if (error instanceof TooLargeError) {
      return { ok: false, failure: { kind: 'SOURCE_TOO_LARGE', limit: 'blocks' } };
    }
    if (error instanceof BodyTooDeepError) {
      return { ok: false, failure: { kind: 'INVALID_BODY', reason: 'TOO_DEEP' } };
    }
    throw error;
  }
}
