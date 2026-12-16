import { GatewayError } from '../errors/gateway-error.js';

/**
 * Typed JQL builder (S15-DR-020). Callers describe a query as clauses; `jql.query` validates and
 * renders it once, and `searchJql` accepts only that output, never a string. Every value is quoted
 * and escaped, or emitted bare only when it is a plain run of ASCII digits. Field names come from
 * an allow-list or validated constructors. Free text goes only into `~` clauses, at most 200
 * characters, with Lucene operators escaped. Anything else fails with `VALIDATION_FAILED`.
 */

/** Standard fields a clause may name. */
export const JQL_STANDARD_FIELDS = [
  'id',
  'issue',
  'key',
  'project',
  'issuetype',
  'status',
  'statusCategory',
  'labels',
  'assignee',
  'reporter',
  'priority',
  'resolution',
  'created',
  'updated',
  'parent',
  'summary',
  'description',
  'comment',
  'text',
] as const;
export type JqlStandardField = (typeof JQL_STANDARD_FIELDS)[number];

/** Standard fields Jira indexes as text; only these and custom fields take `~`. */
export const JQL_TEXT_FIELDS = ['summary', 'description', 'comment', 'text'] as const;
export type JqlTextField = (typeof JQL_TEXT_FIELDS)[number];

export type JqlCustomField = { readonly kind: 'CUSTOM_FIELD'; readonly id: string };
/** `issue.property[key].path`, e.g. `issue.property[procedureos].intent.jobId`. */
export type JqlIssueProperty = {
  readonly kind: 'ISSUE_PROPERTY';
  readonly key: string;
  readonly path: string;
};
/** A search alias declared by a `jira:entityProperty` module, e.g. `posIntentJob`. */
export type JqlAlias = { readonly kind: 'ALIAS'; readonly name: string };
export type JqlField = JqlStandardField | JqlCustomField | JqlIssueProperty | JqlAlias;

/** A non-negative integer emitted without quotes, e.g. an issue or project ID. */
export type JqlNumber = { readonly kind: 'NUMBER'; readonly digits: string };
/** Strings are always quoted. */
export type JqlValue = string | JqlNumber;

export type JqlComparison = 'EQ' | 'NE' | 'GT' | 'GTE' | 'LT' | 'LTE';

export type JqlClause =
  | {
      readonly kind: 'COMPARE';
      readonly field: JqlField;
      readonly op: JqlComparison;
      readonly value: JqlValue;
    }
  | {
      readonly kind: 'IN';
      readonly field: JqlField;
      readonly negated: boolean;
      readonly values: readonly JqlValue[];
    }
  | { readonly kind: 'EMPTY'; readonly field: JqlField; readonly negated: boolean }
  | {
      readonly kind: 'TEXT';
      readonly field: JqlTextField | JqlCustomField;
      readonly negated: boolean;
      readonly text: string;
    }
  | { readonly kind: 'AND' | 'OR'; readonly clauses: readonly JqlClause[] }
  | { readonly kind: 'NOT'; readonly clause: JqlClause };

export type JqlOrder = { readonly field: JqlField; readonly direction?: 'ASC' | 'DESC' };

/** Rendered builder output. Opaque: a cast string or a copied object is refused. */
export type Jql = { readonly kind: 'JQL' };

/** Longest quoted value. */
export const JQL_MAX_VALUE_LENGTH = 255;
/** Longest free text in a `~` clause (S15-DR-020). */
export const JQL_MAX_TEXT_LENGTH = 200;
/** Most values in one `in` list. */
export const JQL_MAX_LIST_VALUES = 1_000;
/** Deepest clause nesting. */
export const JQL_MAX_DEPTH = 16;
/** Longest rendered query. */
export const JQL_MAX_LENGTH = 16_384;

const COMPARISONS: ReadonlyMap<string, string> = new Map([
  ['EQ', '='],
  ['NE', '!='],
  ['GT', '>'],
  ['GTE', '>='],
  ['LT', '<'],
  ['LTE', '<='],
]);
const STANDARD_FIELDS: ReadonlySet<string> = new Set(JQL_STANDARD_FIELDS);
const TEXT_FIELDS: ReadonlySet<string> = new Set(JQL_TEXT_FIELDS);
/** Fields `ORDER BY` cannot use. */
const UNSORTABLE: ReadonlySet<string> = new Set(['text', 'comment', 'description']);
const DIRECTIONS: ReadonlySet<string> = new Set(['ASC', 'DESC']);

const DIGITS = /^[0-9]{1,20}$/;
const PROPERTY_KEY = /^[A-Za-z0-9_-]{1,255}$/;
const PROPERTY_PATH = /^[A-Za-z0-9_]{1,64}(?:\.[A-Za-z0-9_]{1,64}){0,7}$/;
const ALIAS = /^[A-Za-z][A-Za-z0-9]{0,63}$/;
/** Control characters, line and paragraph separators, and unpaired surrogates. */
const FORBIDDEN_CHARACTERS = /[\p{Cc}\p{Zl}\p{Zp}\p{Cs}]/u;
/** Lucene operators Jira's text search interprets (`\` first, so escapes are not doubled). */
const LUCENE_SPECIAL = /[\\+\-&|!(){}[\]^~*?:"/]/g;

const invalid = (): GatewayError => new GatewayError('VALIDATION_FAILED');

/**
 * A string matching `pattern`. Clauses are plain objects, so a part may not be a string at run
 * time; `RegExp.test` would coerce it, and an object can read differently when rendered.
 */
const matches = (pattern: RegExp, value: unknown): value is string =>
  typeof value === 'string' && pattern.test(value);

/** The quoted JQL literal for `value`; fails unless it is 1–`maxLength` safe characters. */
export function quoteJqlString(value: string, maxLength = JQL_MAX_VALUE_LENGTH): string {
  const text: unknown = value;
  if (
    typeof text !== 'string' ||
    text.length === 0 ||
    text.length > maxLength ||
    FORBIDDEN_CHARACTERS.test(text)
  ) {
    throw invalid();
  }
  return `"${value.replace(/[\\"]/g, (c) => `\\${c}`)}"`;
}

/** `text` with every Lucene operator backslash-escaped, so it matches literally. */
export function escapeLuceneText(text: string): string {
  return text.replace(LUCENE_SPECIAL, (c) => `\\${c}`);
}

function renderNumber(value: JqlNumber): string {
  if (!matches(DIGITS, value.digits)) throw invalid();
  return value.digits;
}

function renderValue(value: JqlValue): string {
  return typeof value === 'string' ? quoteJqlString(value) : renderNumber(value);
}

function renderField(field: JqlField): string {
  if (typeof field === 'string') {
    if (!STANDARD_FIELDS.has(field)) throw invalid();
    return field;
  }
  switch (field.kind) {
    case 'CUSTOM_FIELD':
      if (!matches(DIGITS, field.id)) throw invalid();
      return `cf[${field.id}]`;
    case 'ISSUE_PROPERTY':
      if (!matches(PROPERTY_KEY, field.key) || !matches(PROPERTY_PATH, field.path)) throw invalid();
      return `issue.property[${field.key}].${field.path}`;
    case 'ALIAS':
      if (!matches(ALIAS, field.name) || STANDARD_FIELDS.has(field.name)) throw invalid();
      return field.name;
  }
  throw invalid();
}

function renderTextField(field: JqlTextField | JqlCustomField): string {
  const rendered = renderField(field);
  if (!TEXT_FIELDS.has(rendered) && !rendered.startsWith('cf[')) throw invalid();
  return rendered;
}

type Rendered = { readonly text: string; readonly compound: boolean };

const simple = (text: string): Rendered => ({ text, compound: false });
const operand = (child: Rendered): string => (child.compound ? `(${child.text})` : child.text);

function renderClause(node: JqlClause, depth: number): Rendered {
  if (depth > JQL_MAX_DEPTH) throw invalid();
  switch (node.kind) {
    case 'COMPARE': {
      const op = COMPARISONS.get(node.op);
      if (op === undefined) throw invalid();
      return simple(`${renderField(node.field)} ${op} ${renderValue(node.value)}`);
    }
    case 'IN': {
      const { values } = node;
      if (values.length === 0 || values.length > JQL_MAX_LIST_VALUES) throw invalid();
      const op = node.negated ? 'not in' : 'in';
      return simple(`${renderField(node.field)} ${op} (${values.map(renderValue).join(', ')})`);
    }
    case 'EMPTY':
      return simple(`${renderField(node.field)} ${node.negated ? 'is not' : 'is'} EMPTY`);
    case 'TEXT': {
      const text: unknown = node.text;
      if (typeof text !== 'string' || text.length > JQL_MAX_TEXT_LENGTH) throw invalid();
      // The limit applies to the caller's text; escaping at most doubles it.
      const literal = quoteJqlString(escapeLuceneText(text), JQL_MAX_TEXT_LENGTH * 2);
      return simple(`${renderTextField(node.field)} ${node.negated ? '!~' : '~'} ${literal}`);
    }
    case 'AND':
    case 'OR': {
      const { clauses } = node;
      if (clauses.length === 0) throw invalid();
      const parts = clauses.map((child) => renderClause(child, depth + 1));
      const [first] = parts;
      if (parts.length === 1 && first !== undefined) return first;
      return { text: parts.map(operand).join(` ${node.kind} `), compound: true };
    }
    case 'NOT':
      return simple(`NOT ${operand({ ...renderClause(node.clause, depth + 1), compound: true })}`);
  }
  throw invalid();
}

function renderOrder(order: JqlOrder): string {
  const field = renderField(order.field);
  if (UNSORTABLE.has(field)) throw invalid();
  const direction = order.direction ?? 'ASC';
  if (!DIRECTIONS.has(direction)) throw invalid();
  return `${field} ${direction}`;
}

const RENDERED = new WeakMap<Jql, string>();

/** Validates and renders a query. `where` may be omitted only together with an order. */
function query(where?: JqlClause, orderBy: readonly JqlOrder[] = []): Jql {
  let text: string;
  try {
    const parts: string[] = [];
    if (where !== undefined) parts.push(renderClause(where, 0).text);
    if (orderBy.length > 0) parts.push(`ORDER BY ${orderBy.map(renderOrder).join(', ')}`);
    text = parts.join(' ');
  } catch (error) {
    // A malformed clause object is a validation failure, never a partial query.
    if (error instanceof GatewayError) throw error;
    throw invalid();
  }
  if (text.length === 0 || text.length > JQL_MAX_LENGTH) throw invalid();
  const handle: Jql = Object.freeze({ kind: 'JQL' });
  RENDERED.set(handle, text);
  return handle;
}

/**
 * Wraps JQL a registered template rendered (S05-DR-071) so the search accepts it. Only the
 * context register adapter's own renderer calls this; its values were escaped there. The text is
 * length- and control-character-checked here, and the result is as opaque as builder output.
 */
function registeredTemplate(text: string): Jql {
  if (
    typeof text !== 'string' ||
    text.length === 0 ||
    text.length > JQL_MAX_LENGTH ||
    FORBIDDEN_CHARACTERS.test(text)
  ) {
    throw invalid();
  }
  const handle: Jql = Object.freeze({ kind: 'JQL' });
  RENDERED.set(handle, text);
  return handle;
}

/** The rendered text of builder output; refuses anything `jql.query` did not return. */
export function jqlText(value: Jql): string {
  const text = RENDERED.get(value);
  if (text === undefined) throw invalid();
  return text;
}

const compare =
  (op: JqlComparison) =>
  (field: JqlField, value: JqlValue): JqlClause => ({ kind: 'COMPARE', field, op, value });

/** Clause constructors. Validation happens in `query`, so a bad part fails the whole query. */
export const jql = Object.freeze({
  /** JQL rendered by a registered template; see `registeredTemplate`. */
  registeredTemplate,
  eq: compare('EQ'),
  ne: compare('NE'),
  gt: compare('GT'),
  gte: compare('GTE'),
  lt: compare('LT'),
  lte: compare('LTE'),
  in: (field: JqlField, values: readonly JqlValue[]): JqlClause => ({
    kind: 'IN',
    field,
    negated: false,
    values,
  }),
  notIn: (field: JqlField, values: readonly JqlValue[]): JqlClause => ({
    kind: 'IN',
    field,
    negated: true,
    values,
  }),
  isEmpty: (field: JqlField): JqlClause => ({ kind: 'EMPTY', field, negated: false }),
  isNotEmpty: (field: JqlField): JqlClause => ({ kind: 'EMPTY', field, negated: true }),
  /** Free text, matched literally: `field ~ "<escaped>"`. */
  contains: (field: JqlTextField | JqlCustomField, text: string): JqlClause => ({
    kind: 'TEXT',
    field,
    negated: false,
    text,
  }),
  notContains: (field: JqlTextField | JqlCustomField, text: string): JqlClause => ({
    kind: 'TEXT',
    field,
    negated: true,
    text,
  }),
  and: (...clauses: JqlClause[]): JqlClause => ({ kind: 'AND', clauses }),
  or: (...clauses: JqlClause[]): JqlClause => ({ kind: 'OR', clauses }),
  not: (clause: JqlClause): JqlClause => ({ kind: 'NOT', clause }),
  number: (value: string | number): JqlNumber => ({ kind: 'NUMBER', digits: String(value) }),
  customField: (id: string | number): JqlCustomField => ({ kind: 'CUSTOM_FIELD', id: String(id) }),
  issueProperty: (key: string, path: string): JqlIssueProperty => ({
    kind: 'ISSUE_PROPERTY',
    key,
    path,
  }),
  alias: (name: string): JqlAlias => ({ kind: 'ALIAS', name }),
  query,
});
