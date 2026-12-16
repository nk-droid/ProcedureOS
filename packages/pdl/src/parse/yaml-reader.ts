import {
  Composer,
  isAlias,
  isMap,
  isScalar,
  isSeq,
  Parser,
  Scalar,
  type CST,
  type ParsedNode,
} from 'yaml';
import { appendPointer } from '../common/pointer.js';
import { createPdlObject, type ParseContext, type PdlObject } from './parse-context.js';

/**
 * YAML 1.2 reader (design §5.3.1, S06-DR-001 … S06-DR-005) over the `yaml` (eemeli) CST.
 *
 * 1. Lex and parse to CST tokens, then pre-scan them iteratively for the depth and node limits,
 *    so the library's composer never sees a pathological nesting.
 * 2. Compose with the core schema only: no merge keys, no YAML 1.1 types, keys as strings.
 * 3. Walk the composed nodes with an explicit stack into null-prototype objects, rejecting
 *    anchors, aliases, merge keys and explicit tags (aliases are never expanded, so alias bombs
 *    cost nothing) and recording a source span per JSON Pointer.
 */

const COMPOSE_OPTIONS = {
  version: '1.2',
  schema: 'core',
  merge: false,
  resolveKnownTags: false,
  stringKeys: true,
  // Duplicates are detected on the final string keys, identically for YAML and JSON.
  uniqueKeys: false,
  intAsBigInt: false,
  strict: true,
  prettyErrors: false,
  keepSourceTokens: false,
  logLevel: 'silent',
} as const;

/** Warnings that the walk reports with a precise code instead. */
const SUBSUMED_WARNINGS: ReadonlySet<string> = new Set([
  'TAG_RESOLVE_FAILED',
  'BAD_COLLECTION_TYPE',
  'BAD_ALIAS',
]);

const CORE_TAG_PREFIX = 'tag:yaml.org,2002:';

function displayTag(tag: string): string {
  return tag.startsWith(CORE_TAG_PREFIX) ? `!!${tag.slice(CORE_TAG_PREFIX.length)}` : tag;
}

const SCALAR_TOKENS: ReadonlySet<string> = new Set([
  'alias',
  'scalar',
  'single-quoted-scalar',
  'double-quoted-scalar',
  'block-scalar',
]);

/** Counts nodes and nesting on the CST without recursion; false once a limit is exceeded. */
function prescan(tokens: readonly CST.Token[], ctx: ParseContext, base: number): boolean {
  const stack: [CST.Token, number][] = tokens.map((token): [CST.Token, number] => [token, 0]);
  stack.reverse();
  for (let entry = stack.pop(); entry !== undefined; entry = stack.pop()) {
    const [token, depth] = entry;
    if (token.type === 'document') {
      if (token.value !== undefined) stack.push([token.value, depth]);
    } else if (
      token.type === 'block-map' ||
      token.type === 'block-seq' ||
      token.type === 'flow-collection'
    ) {
      const offset = base + token.offset;
      if (!ctx.checkDepth(depth + 1, offset) || !ctx.countNode(offset)) return false;
      const items = [...(token.items as readonly CST.CollectionItem[])].reverse();
      for (const item of items) {
        if (item.value !== undefined) stack.push([item.value, depth + 1]);
        if (item.key !== undefined && item.key !== null) stack.push([item.key, depth + 1]);
      }
    } else if (SCALAR_TOKENS.has(token.type) && !ctx.countNode(base + token.offset)) {
      return false;
    }
  }
  return true;
}

type Task = {
  readonly node: ParsedNode | null;
  readonly pointer: string;
  readonly depth: number;
  readonly parent: PdlObject | unknown[] | null;
  readonly key: string | number;
  readonly keyStart: number;
  readonly keyEnd: number;
  /** Offset for a missing node (`key:` with no value after an explicit `?`). */
  readonly at: number;
};

class YamlWalker {
  readonly #ctx: ParseContext;
  readonly #text: string;
  readonly #base: number;
  #root: unknown = null;

  constructor(ctx: ParseContext, text: string, base: number) {
    this.#ctx = ctx;
    this.#text = text;
    this.#base = base;
  }

  walk(contents: ParsedNode): { value: unknown } | null {
    const stack: Task[] = [
      {
        node: contents,
        pointer: '',
        depth: 0,
        parent: null,
        key: '',
        keyStart: -1,
        keyEnd: -1,
        at: 0,
      },
    ];
    for (let task = stack.pop(); task !== undefined; task = stack.pop()) {
      const children = this.#visit(task);
      if (children === null) return null;
      for (const child of children.reverse()) stack.push(child);
    }
    return { value: this.#root };
  }

  /** Builds the value of one node, stores it and returns its child tasks; null when fatal. */
  #visit(task: Task): Task[] | null {
    const { node, pointer } = task;
    const children: Task[] = [];
    let value: unknown = null;
    let start = task.at;
    let end = task.at;

    if (node !== null) {
      [start, end] = this.#trimmed(node.range[0], node.range[1]);
      this.#checkProps(node, pointer, start, end);
      if (isAlias(node)) {
        this.#ctx.report('YAML_ALIAS_FORBIDDEN', pointer, start, end, {
          construct: 'alias',
          name: `*${node.source}`,
        });
      } else if (isScalar(node)) {
        value = this.#scalar(node.value, pointer, start, end);
      } else if (isMap(node) || isSeq(node)) {
        if (!this.#ctx.checkDepth(task.depth + 1, start)) return null;
        value = isMap(node)
          ? this.#map(node.items, task, children)
          : this.#seq(node.items, task, children);
      } else {
        this.#ctx.syntaxError('Unsupported YAML node.', start, end);
      }
    }

    if (task.parent === null) this.#root = value;
    else if (Array.isArray(task.parent)) task.parent[task.key as number] = value;
    else task.parent[task.key as string] = value;
    this.#ctx.addSpan(pointer, {
      valueStart: start,
      valueEnd: end,
      keyStart: task.keyStart,
      keyEnd: task.keyEnd,
    });
    return children;
  }

  #map(
    items: readonly { key: unknown; value: unknown }[],
    task: Task,
    children: Task[],
  ): PdlObject {
    const object = createPdlObject();
    for (const pair of items) {
      const keyNode = pair.key as ParsedNode | null;
      const valueNode = pair.value as ParsedNode | null;
      if (keyNode === null) continue;
      const [keyStart, keyEnd] = this.#trimmed(keyNode.range[0], keyNode.range[1]);
      if (isAlias(keyNode)) {
        this.#ctx.report('YAML_ALIAS_FORBIDDEN', task.pointer, keyStart, keyEnd, {
          construct: 'alias',
          name: `*${keyNode.source}`,
        });
        continue;
      }
      if (!isScalar(keyNode)) {
        this.#ctx.syntaxError('Mapping keys must be strings.', keyStart, keyEnd);
        continue;
      }
      const key = String(keyNode.value);
      const member = appendPointer(task.pointer, key);
      this.#checkProps(keyNode, member, keyStart, keyEnd);
      if (keyNode.type === Scalar.PLAIN && key === '<<') {
        this.#ctx.report('YAML_ALIAS_FORBIDDEN', member, keyStart, keyEnd, {
          construct: 'merge key',
          name: '<<',
        });
        continue;
      }
      if (!this.#ctx.acceptKey(object, task.pointer, key, keyStart, keyEnd)) continue;
      // Reserve the member now so keys keep document order; the value task fills it.
      object[key] = null;
      children.push({
        node: valueNode,
        pointer: member,
        depth: task.depth + 1,
        parent: object,
        key,
        keyStart,
        keyEnd,
        at: keyEnd,
      });
    }
    return object;
  }

  #seq(items: readonly unknown[], task: Task, children: Task[]): unknown[] {
    const array: unknown[] = new Array<unknown>(items.length).fill(null);
    items.forEach((item, index) => {
      children.push({
        node: item as ParsedNode | null,
        pointer: appendPointer(task.pointer, index),
        depth: task.depth + 1,
        parent: array,
        key: index,
        keyStart: -1,
        keyEnd: -1,
        at: task.keyEnd,
      });
    });
    return array;
  }

  #scalar(value: unknown, pointer: string, start: number, end: number): unknown {
    if (value === null || ['string', 'number', 'boolean'].includes(typeof value)) {
      return this.#ctx.checkScalar(value, pointer, start, end);
    }
    this.#ctx.syntaxError('Unsupported YAML scalar.', start, end);
    return null;
  }

  /** Anchors and explicit tags are forbidden on every node, keys included. */
  #checkProps(node: ParsedNode, pointer: string, start: number, end: number): void {
    if (!isAlias(node) && node.anchor !== undefined) {
      this.#ctx.report('YAML_ALIAS_FORBIDDEN', pointer, start, end, {
        construct: 'anchor',
        name: `&${node.anchor}`,
      });
    }
    if (!isAlias(node) && node.tag !== undefined) {
      this.#ctx.report('YAML_TAG_FORBIDDEN', pointer, start, end, { tag: displayTag(node.tag) });
    }
  }

  /** Absolute offsets of a node, without trailing whitespace and line breaks. */
  #trimmed(start: number, end: number): [number, number] {
    let last = Math.max(start, end);
    while (last > start && /[ \t\r\n]/.test(this.#text.charAt(last - 1))) last--;
    return [this.#base + start, this.#base + last];
  }
}

/** Reads the YAML in `text` (BOM already removed; `base` is its offset in the original). */
export function readYaml(text: string, base: number, ctx: ParseContext): { value: unknown } | null {
  const tokens = [...new Parser().parse(text)];
  if (!prescan(tokens, ctx, base)) return null;

  const documents = [...new Composer(COMPOSE_OPTIONS).compose(tokens, true, text.length)];
  const second = documents[1];
  if (second !== undefined) {
    ctx.report('MULTIPLE_DOCUMENTS', '', base + second.range[0], base + second.range[0], {
      count: documents.length,
    });
    return null;
  }
  const document = documents[0];
  for (const warning of document?.warnings ?? []) {
    if (SUBSUMED_WARNINGS.has(warning.code)) continue;
    ctx.report('YAML_WARNING', '', base + warning.pos[0], base + warning.pos[1], {
      detail: warning.message,
      yamlCode: warning.code,
    });
  }
  const error = document?.errors[0];
  if (error !== undefined) {
    ctx.report('PDL_PARSE_ERROR', '', base + error.pos[0], base + error.pos[1], {
      detail: error.message,
      yamlCode: error.code,
    });
    return null;
  }
  const contents = document?.contents ?? null;
  const empty =
    contents === null ||
    (isScalar(contents) &&
      contents.value === null &&
      contents.range[0] === contents.range[1] &&
      contents.tag === undefined &&
      contents.anchor === undefined);
  if (empty) {
    ctx.syntaxError('The document is empty.', base, base);
    return null;
  }
  return new YamlWalker(ctx, text, base).walk(contents);
}
