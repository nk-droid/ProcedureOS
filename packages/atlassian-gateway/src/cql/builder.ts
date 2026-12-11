import { isConfluenceId, isSpaceKey } from '../confluence/ids.js';
import { GatewayError } from '../errors/gateway-error.js';

/**
 * Typed CQL builder (S15-DR-020, design §9). Callers never write CQL: fields, operators and
 * keywords come from this module, and every value is a double-quoted literal with `\` and `"`
 * escaped, so no value can close its literal and add a clause. Free text is limited to 200
 * characters and appears only in `text ~` and `siteSearch ~` clauses.
 *
 * Assumed CQL syntax: values, numeric IDs included, may be double-quoted, and inside a quoted
 * literal `\` escapes `\` and `"`. [VERIFY: SPK-03 CQL quoting]
 */

export const CQL_CONTENT_TYPES = ['page'] as const;
/** What a query searches; R1 searches pages only. */
export type CqlContentType = (typeof CQL_CONTENT_TYPES)[number];

/** A complete query from `buildCql`: the only CQL the Confluence client accepts. */
export type Cql<T extends CqlContentType = CqlContentType> = string & {
  readonly __brand: 'Cql';
  readonly __contentType: T;
};

const CONDITION: unique symbol = Symbol('CqlCondition');

/** One condition from the `cql` functions; opaque, so callers cannot splice in raw CQL. */
export type CqlCondition = { readonly [CONDITION]: string };

export const CQL_FREE_TEXT_MAX_CHARS = 200;
/** Most values in one `in (...)` list. */
export const CQL_MAX_LIST_VALUES = 100;

export const CQL_ORDER_FIELDS = ['created', 'lastmodified', 'title'] as const;
export type CqlOrderField = (typeof CQL_ORDER_FIELDS)[number];
export type CqlOrder = { readonly field: CqlOrderField; readonly direction: 'asc' | 'desc' };

export type CqlQuery<T extends CqlContentType> = {
  readonly type: T;
  readonly where?: CqlCondition;
  readonly orderBy?: CqlOrder;
};

const invalid = (): GatewayError => new GatewayError('VALIDATION_FAILED');

/** A double-quoted CQL string literal; `\` and `"` are backslash-escaped. */
export function quoteCqlValue(value: string): string {
  return `"${value.replace(/[\\"]/g, (char) => `\\${char}`)}"`;
}

const LONE_SURROGATE = /[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/g;
const LINE_BREAKING = /[\p{Cc}\p{Zl}\p{Zp}]/gu;

/**
 * Free text as it will be searched: lone surrogates become U+FFFD (they cannot be URI-encoded),
 * control and line-separator characters become spaces, and the ends are trimmed. Empty text or
 * text over 200 characters is `VALIDATION_FAILED`.
 */
export function normalizeCqlFreeText(value: string): string {
  const input: unknown = value;
  if (typeof input !== 'string') throw invalid();
  const text = input.replace(LONE_SURROGATE, '\uFFFD').replace(LINE_BREAKING, ' ').trim();
  const chars = Array.from(text).length;
  if (chars === 0 || chars > CQL_FREE_TEXT_MAX_CHARS) throw invalid();
  return text;
}

const condition = (text: string): CqlCondition => Object.freeze({ [CONDITION]: text });

function listOf(
  values: string | readonly string[],
  valid: (value: unknown) => value is string,
): string[] {
  const input: unknown = values;
  if (typeof input !== 'string' && !Array.isArray(input)) throw invalid();
  const list: unknown[] = typeof input === 'string' ? [input] : [...(input as unknown[])];
  if (list.length === 0 || list.length > CQL_MAX_LIST_VALUES) throw invalid();
  if (!list.every(valid)) throw invalid();
  return list;
}

function equalsOrIn(field: string, values: readonly string[]): CqlCondition {
  const [only] = values;
  if (values.length === 1 && only !== undefined) {
    return condition(`${field} = ${quoteCqlValue(only)}`);
  }
  return condition(`${field} IN (${values.map(quoteCqlValue).join(', ')})`);
}

function combine(keyword: 'AND' | 'OR', conditions: readonly CqlCondition[]): CqlCondition {
  const [first] = conditions;
  if (first === undefined || !conditions.every(isCondition)) throw invalid();
  if (conditions.length === 1) return first;
  return condition(`(${conditions.map((c) => c[CONDITION]).join(` ${keyword} `)})`);
}

function isCondition(value: unknown): value is CqlCondition {
  return (
    typeof value === 'object' &&
    value !== null &&
    typeof (value as Partial<CqlCondition>)[CONDITION] === 'string'
  );
}

/** Condition builders. Invalid IDs, keys or text are `VALIDATION_FAILED`. */
export const cql = Object.freeze({
  /** `space = "KEY"` or `space IN (...)`. */
  space: (keys: string | readonly string[]): CqlCondition =>
    equalsOrIn('space', listOf(keys, isSpaceKey)),
  /** `id = "123"` or `id IN (...)`. */
  id: (ids: string | readonly string[]): CqlCondition =>
    equalsOrIn('id', listOf(ids, isConfluenceId)),
  /** Pages below a page in the tree. */
  ancestor: (pageId: string): CqlCondition =>
    equalsOrIn('ancestor', listOf(pageId, isConfluenceId)),
  /** Full-text match on title, body and labels. */
  text: (freeText: string): CqlCondition =>
    condition(`text ~ ${quoteCqlValue(normalizeCqlFreeText(freeText))}`),
  /** Confluence's own search ranking over the same fields. */
  siteSearch: (freeText: string): CqlCondition =>
    condition(`siteSearch ~ ${quoteCqlValue(normalizeCqlFreeText(freeText))}`),
  and: (...conditions: readonly CqlCondition[]): CqlCondition => combine('AND', conditions),
  or: (...conditions: readonly CqlCondition[]): CqlCondition => combine('OR', conditions),
});

const ORDER_FIELDS: Readonly<Record<CqlOrderField, string>> = {
  created: 'created',
  lastmodified: 'lastmodified',
  title: 'title',
};
const ORDER_DIRECTIONS: Readonly<Record<CqlOrder['direction'], string>> = {
  asc: 'ASC',
  desc: 'DESC',
};

/** Reads CQL left to right; every method consumes input only when it matches. */
class CqlReader {
  readonly #text: string;
  #at = 0;

  constructor(text: string) {
    this.#text = text;
  }

  get done(): boolean {
    return this.#at === this.#text.length;
  }

  eat(token: string): boolean {
    if (!this.#text.startsWith(token, this.#at)) return false;
    this.#at += token.length;
    return true;
  }

  /** A literal as `quoteCqlValue` writes it, decoded; `null` when there is none here. */
  literal(): string | null {
    if (this.#text.charAt(this.#at) !== '"') return null;
    let value = '';
    for (let i = this.#at + 1; i < this.#text.length; i += 1) {
      const char = this.#text.charAt(i);
      if (char === '"') {
        this.#at = i + 1;
        return value;
      }
      if (char === '\\') {
        const escaped = this.#text.charAt(i + 1);
        if (escaped !== '\\' && escaped !== '"') return null;
        value += escaped;
        i += 1;
      } else {
        value += char;
      }
    }
    return null;
  }
}

const isFreeText = (value: string): boolean => {
  try {
    return normalizeCqlFreeText(value) === value;
  } catch {
    return false;
  }
};

const EQUALITY_FIELDS: readonly (readonly [string, (value: string) => boolean])[] = [
  ['space', isSpaceKey],
  ['id', isConfluenceId],
  ['ancestor', isConfluenceId],
];
const LIST_FIELDS = new Set(['space', 'id']);
const TEXT_FIELDS = ['text', 'siteSearch'];

function readLeaf(reader: CqlReader): boolean {
  for (const field of TEXT_FIELDS) {
    if (reader.eat(`${field} ~ `)) {
      const text = reader.literal();
      return text !== null && isFreeText(text);
    }
  }
  for (const [field, valid] of EQUALITY_FIELDS) {
    if (reader.eat(`${field} = `)) {
      const value = reader.literal();
      return value !== null && valid(value);
    }
    if (LIST_FIELDS.has(field) && reader.eat(`${field} IN (`)) {
      let count = 0;
      do {
        const value = reader.literal();
        if (value === null || !valid(value)) return false;
        count += 1;
      } while (reader.eat(', '));
      return reader.eat(')') && count >= 2 && count <= CQL_MAX_LIST_VALUES;
    }
  }
  return false;
}

/**
 * Deepest group nesting `isBuilderCql` reads. A group costs at least 14 characters, so no query
 * the Confluence client would send (4,000 characters at most) nests this deep; the bound only
 * keeps hostile input from exhausting the stack.
 */
const MAX_GROUP_DEPTH = 512;

/** A condition as the `cql` functions write it: a leaf, or a parenthesized AND/OR group. */
function readCondition(reader: CqlReader, depth: number): boolean {
  if (!reader.eat('(')) return readLeaf(reader);
  if (depth >= MAX_GROUP_DEPTH || !readCondition(reader, depth + 1)) return false;
  const keyword = reader.eat(' AND ') ? 'AND' : reader.eat(' OR ') ? 'OR' : null;
  if (keyword === null || !readCondition(reader, depth + 1)) return false;
  while (!reader.eat(')')) {
    if (!reader.eat(` ${keyword} `) || !readCondition(reader, depth + 1)) return false;
  }
  return true;
}

/**
 * Whether `text` is a query `buildCql` could have written (S15-DR-020). `Cql` is a branded string,
 * so a cast string type-checks; the Confluence client calls this so that only builder-shaped CQL,
 * with every value valid for its field, reaches Atlassian.
 */
export function isBuilderCql(text: string): boolean {
  const reader = new CqlReader(text);
  if (!reader.eat('type = ')) return false;
  const type = reader.literal();
  if (type === null || !(CQL_CONTENT_TYPES as readonly string[]).includes(type)) return false;
  if (reader.eat(' AND ') && !readCondition(reader, 0)) return false;
  if (reader.eat(' ORDER BY ')) {
    const field = CQL_ORDER_FIELDS.find((name) => reader.eat(`${name} `));
    if (field === undefined || !(reader.eat('ASC') || reader.eat('DESC'))) return false;
  }
  return reader.done;
}

/** `type = "<type>" [AND <where>] [ORDER BY <field> <direction>]`. */
export function buildCql<T extends CqlContentType>(query: CqlQuery<T>): Cql<T> {
  if (!(CQL_CONTENT_TYPES as readonly string[]).includes(query.type)) throw invalid();
  let text = `type = ${quoteCqlValue(query.type)}`;
  if (query.where !== undefined) {
    if (!isCondition(query.where)) throw invalid();
    text += ` AND ${query.where[CONDITION]}`;
  }
  if (query.orderBy !== undefined) {
    const field = Object.hasOwn(ORDER_FIELDS, query.orderBy.field)
      ? ORDER_FIELDS[query.orderBy.field]
      : undefined;
    const direction = Object.hasOwn(ORDER_DIRECTIONS, query.orderBy.direction)
      ? ORDER_DIRECTIONS[query.orderBy.direction]
      : undefined;
    if (field === undefined || direction === undefined) throw invalid();
    text += ` ORDER BY ${field} ${direction}`;
  }
  return text as Cql<T>;
}
