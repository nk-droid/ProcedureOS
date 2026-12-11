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
  const text = value.replace(LONE_SURROGATE, '\uFFFD').replace(LINE_BREAKING, ' ').trim();
  const chars = Array.from(text).length;
  if (chars === 0 || chars > CQL_FREE_TEXT_MAX_CHARS) throw invalid();
  return text;
}

const condition = (text: string): CqlCondition => Object.freeze({ [CONDITION]: text });

function listOf(values: string | readonly string[], valid: (value: unknown) => boolean): string[] {
  const list = typeof values === 'string' ? [values] : [...values];
  if (list.length === 0 || list.length > CQL_MAX_LIST_VALUES || !list.every(valid)) {
    throw invalid();
  }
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
