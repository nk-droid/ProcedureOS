import type { BlockNode, InlineMark, InlineNode, ListItemNode, TableRowNode } from './ir.js';
import {
  BodyTooDeepError,
  isoDate,
  MAX_BODY_DEPTH,
  safeName,
  SILENT_MACROS,
  TRANSCLUSION_MACROS,
  TRANSPARENT_MACROS,
} from './ir.js';

/**
 * Atlassian Document Format → the neutral tree (S04-DR-020, S04-DR-022). The document arrives
 * already decoded (the application layer decodes body bytes through the gateway's strict JSON
 * decoder). Unknown nodes become placeholders; extension content is never descended into, so no
 * macro is expanded. `[VERIFY: SPK-03]` Node coverage follows the published ADF schema; the live
 * page shapes are confirmed by SPK-03 Q10.
 */

type Json = Readonly<Record<string, unknown>>;

const isObject = (value: unknown): value is Json =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

const str = (value: unknown): string => (typeof value === 'string' ? value : '');

const attrsOf = (node: Json): Json => (isObject(node['attrs']) ? node['attrs'] : {});

/** The node's children with their JSON pointers. */
function children(node: Json, path: string): { node: Json; path: string }[] {
  const content = node['content'];
  if (!Array.isArray(content)) return [];
  const out: { node: Json; path: string }[] = [];
  content.forEach((child: unknown, index) => {
    if (isObject(child)) out.push({ node: child, path: `${path}/content/${String(index)}` });
  });
  return out;
}

const MARK_KINDS: Readonly<Record<string, InlineMark['kind']>> = {
  strong: 'STRONG',
  em: 'EM',
  code: 'CODE',
  link: 'LINK',
};

function marksOf(node: Json): InlineMark[] {
  const marks = node['marks'];
  if (!Array.isArray(marks)) return [];
  const out: InlineMark[] = [];
  for (const mark of marks) {
    if (!isObject(mark)) continue;
    const kind = MARK_KINDS[str(mark['type'])];
    if (kind === undefined) continue;
    if (kind === 'LINK') out.push({ kind, href: str(attrsOf(mark)['href']) });
    else out.push({ kind });
  }
  return out;
}

function extensionKey(node: Json): string {
  return str(attrsOf(node)['extensionKey']);
}

class AdfReader {
  private depth = 0;

  private enter(): void {
    this.depth += 1;
    if (this.depth > MAX_BODY_DEPTH) throw new BodyTooDeepError();
  }

  private leave(): void {
    this.depth -= 1;
  }

  blocks(node: Json, path: string): BlockNode[] {
    this.enter();
    try {
      return children(node, path).flatMap((child) => this.block(child.node, child.path));
    } finally {
      this.leave();
    }
  }

  inlines(node: Json, path: string): InlineNode[] {
    this.enter();
    try {
      return children(node, path).flatMap((child) => this.inline(child.node));
    } finally {
      this.leave();
    }
  }

  private block(node: Json, path: string): BlockNode[] {
    const type = str(node['type']);
    const attrs = attrsOf(node);
    switch (type) {
      case 'paragraph':
        return [{ t: 'paragraph', inlines: this.inlines(node, path), path }];
      case 'heading': {
        const level = typeof attrs['level'] === 'number' ? attrs['level'] : 1;
        return [{ t: 'heading', level, inlines: this.inlines(node, path), path }];
      }
      case 'bulletList':
      case 'orderedList':
        return [{ t: 'list', itemKind: 'LIST_ITEM', items: this.listItems(node, path), path }];
      case 'taskList':
        return [{ t: 'list', itemKind: 'TASK_ITEM', items: this.taskItems(node, path), path }];
      case 'decisionList':
        return [{ t: 'list', itemKind: 'DECISION_ITEM', items: this.taskItems(node, path), path }];
      case 'table':
        return [{ t: 'table', rows: this.rows(node, path), path }];
      case 'panel':
        return [{ t: 'container', kind: 'PANEL', children: this.blocks(node, path), path }];
      case 'blockquote':
        return [{ t: 'container', kind: 'QUOTE', children: this.blocks(node, path), path }];
      case 'expand':
      case 'nestedExpand':
        return [
          {
            t: 'container',
            kind: 'EXPAND',
            title: [{ t: 'text', text: str(attrs['title']), marks: [] }],
            children: this.blocks(node, path),
            path,
          },
        ];
      case 'codeBlock':
        return [{ t: 'code', text: this.plainText(node, path), path }];
      case 'rule':
        return [{ t: 'rule', path }];
      case 'mediaSingle':
      case 'mediaGroup':
        return [
          {
            t: 'placeholder',
            code: 'IMAGE_ALT_TEXT_ONLY',
            nodeType: 'media',
            text: this.altText(node, path),
            path,
          },
        ];
      case 'layoutSection':
      case 'layoutColumn':
        return [{ t: 'group', children: this.blocks(node, path) }];
      case 'blockCard':
      case 'embedCard': {
        const url = str(attrs['url']);
        if (url === '') break;
        return [
          {
            t: 'paragraph',
            inlines: [{ t: 'text', text: url, marks: [{ kind: 'LINK', href: url }] }],
            path,
          },
        ];
      }
      case 'extension':
      case 'bodiedExtension': {
        const key = extensionKey(node);
        if (SILENT_MACROS.has(key)) return [];
        if (type === 'bodiedExtension' && TRANSPARENT_MACROS.has(key)) {
          return [{ t: 'group', children: this.blocks(node, path) }];
        }
        return [
          {
            t: 'placeholder',
            code: TRANSCLUSION_MACROS.has(key)
              ? 'TRANSCLUSION_NOT_EXPANDED'
              : 'SOURCE_CONTENT_UNSUPPORTED',
            nodeType: type,
            macroName: safeName(key),
            path,
          },
        ];
      }
      default:
        break;
    }
    return [
      { t: 'placeholder', code: 'SOURCE_CONTENT_UNSUPPORTED', nodeType: safeName(type), path },
    ];
  }

  private listItems(node: Json, path: string): ListItemNode[] {
    this.enter();
    try {
      return children(node, path)
        .filter((child) => str(child.node['type']) === 'listItem')
        .map((child) => ({ children: this.blocks(child.node, child.path), path: child.path }));
    } finally {
      this.leave();
    }
  }

  /** Task and decision items hold inline content; a nested task list nests under the item before it. */
  private taskItems(node: Json, path: string): ListItemNode[] {
    this.enter();
    try {
      const items: { children: BlockNode[]; path: string }[] = [];
      for (const child of children(node, path)) {
        const type = str(child.node['type']);
        if (type === 'taskItem' || type === 'decisionItem') {
          items.push({
            children: [
              { t: 'paragraph', inlines: this.inlines(child.node, child.path), path: child.path },
            ],
            path: child.path,
          });
        } else if (type === 'taskList') {
          const nested = this.block(child.node, child.path);
          const previous = items.at(-1);
          if (previous === undefined) items.push({ children: nested, path: child.path });
          else previous.children.push(...nested);
        }
      }
      return items;
    } finally {
      this.leave();
    }
  }

  private rows(node: Json, path: string): TableRowNode[] {
    this.enter();
    try {
      return children(node, path)
        .filter((child) => str(child.node['type']) === 'tableRow')
        .map((row) => ({
          cells: children(row.node, row.path)
            .filter((cell) => ['tableCell', 'tableHeader'].includes(str(cell.node['type'])))
            .map((cell) => this.blocks(cell.node, cell.path)),
          path: row.path,
        }));
    } finally {
      this.leave();
    }
  }

  private plainText(node: Json, path: string): string {
    return this.inlines(node, path)
      .map((inline) => (inline.t === 'text' ? inline.text : inline.t === 'break' ? '\n' : ''))
      .join('');
  }

  private altText(node: Json, path: string): string {
    this.enter();
    try {
      return children(node, path)
        .map((child) => str(attrsOf(child.node)['alt']))
        .filter((alt) => alt !== '')
        .join(' ');
    } finally {
      this.leave();
    }
  }

  private inline(node: Json): InlineNode[] {
    const type = str(node['type']);
    const attrs = attrsOf(node);
    switch (type) {
      case 'text':
        return [{ t: 'text', text: str(node['text']), marks: marksOf(node) }];
      case 'hardBreak':
        return [{ t: 'break' }];
      case 'mention':
        return [{ t: 'mention' }];
      case 'emoji': {
        const text = str(attrs['text']) || str(attrs['shortName']);
        return text === '' ? [] : [{ t: 'text', text, marks: [] }];
      }
      case 'date': {
        const date = isoDate(attrs['timestamp']);
        return date === undefined ? [] : [{ t: 'text', text: date, marks: [] }];
      }
      case 'status':
        return [{ t: 'status', text: str(attrs['text']) }];
      case 'inlineCard': {
        const url = str(attrs['url']);
        return url === '' ? [] : [{ t: 'text', text: url, marks: [{ kind: 'LINK', href: url }] }];
      }
      case 'placeholder':
        return [];
      case 'mediaInline':
        return [{ t: 'warning', code: 'IMAGE_ALT_TEXT_ONLY', detail: 'media' }];
      case 'inlineExtension': {
        const key = extensionKey(node);
        if (SILENT_MACROS.has(key)) return [];
        return [
          {
            t: 'warning',
            code: TRANSCLUSION_MACROS.has(key)
              ? 'TRANSCLUSION_NOT_EXPANDED'
              : 'SOURCE_CONTENT_UNSUPPORTED',
            detail: safeName(key),
          },
        ];
      }
      default:
        return [{ t: 'warning', code: 'SOURCE_CONTENT_UNSUPPORTED', detail: safeName(type) }];
    }
  }
}

export type AdfParse = { readonly ok: true; readonly blocks: BlockNode[] } | { readonly ok: false };

/** Reads an ADF `doc`; anything else is not a document. Throws {@link BodyTooDeepError}. */
export function readAdf(document: unknown): AdfParse {
  if (!isObject(document) || document['type'] !== 'doc' || !Array.isArray(document['content'])) {
    return { ok: false };
  }
  return { ok: true, blocks: new AdfReader().blocks(document, '') };
}
