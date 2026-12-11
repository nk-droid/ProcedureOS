import { describe, expect, it } from 'vitest';
import { intBetween, seededRandom } from '../../test/support/prng.js';
import { MAX_CQL_LENGTH } from '../confluence/search.js';
import { GatewayError } from '../errors/gateway-error.js';
import { buildCql, cql, isBuilderCql, quoteCqlValue } from './builder.js';
import type { CqlCondition, CqlOrder } from './builder.js';

/**
 * Seeded property runs (S15-DR-020, design §9): whatever text a caller passes, the generated CQL
 * lexes to exactly the clause structure the builder calls describe, so no value ever leaves its
 * quoted literal. The lexer below is an independent reading of CQL, not the builder's own code.
 */
const RUNS = 5_000;

/** Fragments chosen to attack quoting: quotes, escapes, CQL syntax, controls, odd Unicode. */
const ALPHABET = [
  '"',
  '\\',
  "'",
  ' ',
  'a',
  'Z',
  '7',
  '(',
  ')',
  ',',
  '=',
  '~',
  '!=',
  '*',
  '?',
  ':',
  ';',
  'AND',
  'OR',
  'NOT',
  ' ORDER BY ',
  'type = blogpost',
  '\\"',
  '"\\',
  '\n',
  '\r',
  '\t',
  '\u0000',
  '\u001b',
  '\u007f',
  '\u0085',
  '\u2028',
  '\u2029',
  'é',
  '中',
  '😀',
  '\uD800',
  '\uDC00',
  '\uFFFF',
];

const pick = <T>(random: () => number, items: readonly T[]): T =>
  items[intBetween(random, 0, items.length - 1)]!;

function randomText(random: () => number): string {
  const length = intBetween(random, 0, random() < 0.1 ? 260 : 40);
  return Array.from({ length }, () => pick(random, ALPHABET)).join('');
}

type Token =
  | { readonly kind: 'word'; readonly value: string }
  | { readonly kind: 'op'; readonly value: string }
  | { readonly kind: 'punct'; readonly value: string }
  | { readonly kind: 'string'; readonly value: string };

const word = (value: string): Token => ({ kind: 'word', value });
const op = (value: string): Token => ({ kind: 'op', value });
const punct = (value: string): Token => ({ kind: 'punct', value });
const str = (value: string): Token => ({ kind: 'string', value });

/** A minimal CQL lexer: double-quoted literals with backslash escapes, words, `=`/`~`, `(),`. */
function lex(input: string): Token[] {
  const tokens: Token[] = [];
  let i = 0;
  while (i < input.length) {
    const char = input[i]!;
    if (char === ' ') {
      i += 1;
    } else if (char === '"') {
      let value = '';
      i += 1;
      for (;;) {
        if (i >= input.length) throw new Error(`unterminated literal in ${input}`);
        const c = input[i]!;
        if (c === '\\') {
          if (i + 1 >= input.length) throw new Error(`dangling escape in ${input}`);
          value += input[i + 1]!;
          i += 2;
        } else if (c === '"') {
          i += 1;
          break;
        } else {
          value += c;
          i += 1;
        }
      }
      tokens.push(str(value));
    } else if (char === '=' || char === '~') {
      tokens.push(op(char));
      i += 1;
    } else if (char === '(' || char === ')' || char === ',') {
      tokens.push(punct(char));
      i += 1;
    } else {
      const match = /^[A-Za-z][A-Za-z.]*/.exec(input.slice(i));
      if (match === null) throw new Error(`unexpected ${JSON.stringify(char)} in ${input}`);
      tokens.push(word(match[0]));
      i += match[0].length;
    }
  }
  return tokens;
}

function attempt(fn: () => Token[]): { readonly tokens?: Token[]; readonly error?: unknown } {
  try {
    return { tokens: fn() };
  } catch (error) {
    return { error };
  }
}

/** Independent statement of the free-text rule the builder applies. */
function expectedFreeText(text: string): string | null {
  const normalized = text
    .replace(/[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/g, '\uFFFD')
    .replace(/[\p{Cc}\p{Zl}\p{Zp}]/gu, ' ')
    .trim();
  const chars = Array.from(normalized).length;
  return chars === 0 || chars > 200 ? null : normalized;
}

/** A condition paired with the tokens it must lex to. */
type Built = { readonly condition: CqlCondition; readonly tokens: readonly Token[] };

function equalsOrIn(field: string, values: readonly string[]): Token[] {
  if (values.length === 1) return [word(field), op('='), str(values[0]!)];
  const list = values.flatMap((v, i) => (i === 0 ? [str(v)] : [punct(','), str(v)]));
  return [word(field), word('IN'), punct('('), ...list, punct(')')];
}

function randomLeaf(random: () => number): Built {
  for (;;) {
    const kind = intBetween(random, 0, 4);
    if (kind <= 1) {
      const text = randomText(random);
      const expected = expectedFreeText(text);
      if (expected === null) continue;
      const field = kind === 0 ? 'text' : 'siteSearch';
      const condition = kind === 0 ? cql.text(text) : cql.siteSearch(text);
      return { condition, tokens: [word(field), op('~'), str(expected)] };
    }
    if (kind === 2) {
      const keys = Array.from({ length: intBetween(random, 1, 3) }, () =>
        random() < 0.8
          ? `K${String(intBetween(random, 0, 9_999))}`
          : `~acc:${String(intBetween(random, 0, 99))}`,
      );
      return { condition: cql.space(keys), tokens: equalsOrIn('space', keys) };
    }
    const ids = Array.from({ length: intBetween(random, 1, 3) }, () =>
      String(intBetween(random, 1, 2 ** 31)),
    );
    if (kind === 3) return { condition: cql.id(ids), tokens: equalsOrIn('id', ids) };
    return { condition: cql.ancestor(ids[0]!), tokens: equalsOrIn('ancestor', [ids[0]!]) };
  }
}

function randomTree(random: () => number, depth: number): Built {
  if (depth === 0 || random() < 0.4) return randomLeaf(random);
  const keyword = random() < 0.5 ? 'AND' : 'OR';
  const children = Array.from({ length: intBetween(random, 2, 3) }, () =>
    randomTree(random, depth - 1),
  );
  const conditions = children.map((c) => c.condition);
  const condition = keyword === 'AND' ? cql.and(...conditions) : cql.or(...conditions);
  const inner = children.flatMap((c, i) => (i === 0 ? c.tokens : [word(keyword), ...c.tokens]));
  return { condition, tokens: [punct('('), ...inner, punct(')')] };
}

const ORDERS: readonly (CqlOrder | undefined)[] = [
  undefined,
  { field: 'lastmodified', direction: 'desc' },
  { field: 'title', direction: 'asc' },
];

describe('CQL builder escaping properties', () => {
  it('round-trips any string through a quoted literal that ends exactly where it should', () => {
    const random = seededRandom(0xc0ffee);
    for (let run = 0; run < RUNS; run += 1) {
      const value = randomText(random);
      const quoted = quoteCqlValue(value);
      expect(lex(quoted)).toEqual([str(value)]);
    }
  });

  it('keeps free text inside its literal for every input the builder accepts', () => {
    const random = seededRandom(0x5eed);
    const violations: { readonly text: string; readonly got: unknown }[] = [];
    let accepted = 0;
    let rejected = 0;
    for (let run = 0; run < RUNS; run += 1) {
      const text = randomText(random);
      const expected = expectedFreeText(text);
      const outcome = attempt(() => lex(buildCql({ type: 'page', where: cql.text(text) })));
      const holds =
        expected === null
          ? outcome.error instanceof GatewayError && outcome.error.code === 'VALIDATION_FAILED'
          : outcome.error === undefined &&
            JSON.stringify(outcome.tokens) ===
              JSON.stringify([
                word('type'),
                op('='),
                str('page'),
                word('AND'),
                word('text'),
                op('~'),
                str(expected),
              ]);
      if (!holds) violations.push({ text, got: outcome.tokens ?? outcome.error });
      if (expected === null) rejected += 1;
      else accepted += 1;
    }
    expect(violations.slice(0, 3)).toEqual([]);
    // Both branches must be exercised for the property to mean anything.
    expect(accepted).toBeGreaterThan(RUNS / 2);
    expect(rejected).toBeGreaterThan(0);
  });

  it('lexes nested queries to exactly the structure the builder calls describe', () => {
    const random = seededRandom(42);
    for (let run = 0; run < RUNS / 5; run += 1) {
      const tree = randomTree(random, 3);
      const orderBy = pick(random, ORDERS);
      const query = buildCql({
        type: 'page',
        where: tree.condition,
        ...(orderBy ? { orderBy } : {}),
      });
      const order =
        orderBy === undefined
          ? []
          : [word('ORDER'), word('BY'), word(orderBy.field), word(orderBy.direction.toUpperCase())];
      expect(lex(query)).toEqual([
        word('type'),
        op('='),
        str('page'),
        word('AND'),
        ...tree.tokens,
        ...order,
      ]);
    }
  });
});

/** Independent reading of the builder's grammar over lexer tokens, whitespace aside. */
function isBuilderShape(tokens: readonly Token[]): boolean {
  let at = 0;
  const next = (kind: Token['kind'], value?: string): Token | null => {
    const token = tokens[at];
    if (token?.kind !== kind || (value !== undefined && token.value !== value)) return null;
    at += 1;
    return token;
  };
  const leaf = (): boolean => {
    const field = next('word');
    if (field === null) return false;
    if (field.value === 'text' || field.value === 'siteSearch') {
      return next('op', '~') !== null && next('string') !== null;
    }
    if (!['space', 'id', 'ancestor'].includes(field.value)) return false;
    if (next('op', '=') !== null) return next('string') !== null;
    if (field.value === 'ancestor' || next('word', 'IN') === null || next('punct', '(') === null) {
      return false;
    }
    do {
      if (next('string') === null) return false;
    } while (next('punct', ',') !== null);
    return next('punct', ')') !== null;
  };
  const condition = (): boolean => {
    if (next('punct', '(') === null) return leaf();
    if (!condition()) return false;
    const keyword = next('word', 'AND') ?? next('word', 'OR');
    if (keyword === null) return false;
    do {
      if (!condition()) return false;
    } while (next('word', keyword.value) !== null);
    return next('punct', ')') !== null;
  };
  if (
    next('word', 'type') === null ||
    next('op', '=') === null ||
    next('string', 'page') === null
  ) {
    return false;
  }
  if (next('word', 'AND') !== null && !condition()) return false;
  if (next('word', 'ORDER') !== null) {
    const field = next('word', 'BY') === null ? null : next('word');
    const direction = next('word');
    if (
      field === null ||
      direction === null ||
      !['created', 'lastmodified', 'title'].includes(field.value) ||
      !['ASC', 'DESC'].includes(direction.value)
    ) {
      return false;
    }
  }
  return at === tokens.length;
}

/** One random edit: insert a fragment, delete a few characters, or overwrite one. */
function mutate(random: () => number, text: string): string {
  const at = intBetween(random, 0, text.length);
  const kind = intBetween(random, 0, 2);
  if (kind === 0) return text.slice(0, at) + pick(random, ALPHABET) + text.slice(at);
  if (kind === 1) return text.slice(0, at) + text.slice(at + intBetween(random, 1, 3));
  return text.slice(0, at) + pick(random, ALPHABET) + text.slice(at + 1);
}

function randomQuery(random: () => number): string {
  const orderBy = pick(random, ORDERS);
  return buildCql({
    type: 'page',
    ...(random() < 0.9 ? { where: randomTree(random, 3).condition } : {}),
    ...(orderBy ? { orderBy } : {}),
  });
}

describe('isBuilderCql (the searchPages runtime check)', () => {
  it('accepts every query the builder writes', () => {
    const random = seededRandom(0xb1d);
    const refused: string[] = [];
    for (let run = 0; run < RUNS / 5; run += 1) {
      const query = randomQuery(random);
      if (!isBuilderCql(query)) refused.push(query);
    }
    expect(refused.slice(0, 3)).toEqual([]);
  });

  it('accepts builder nesting as deep as the client length limit allows', () => {
    let where = cql.id('1');
    let query: string = buildCql({ type: 'page', where });
    for (;;) {
      where = cql.or(where, cql.id('1'));
      const deeper = buildCql({ type: 'page', where });
      if (deeper.length > MAX_CQL_LENGTH) break;
      query = deeper;
    }
    expect(query.length).toBeGreaterThan(MAX_CQL_LENGTH - 20);
    expect(isBuilderCql(query)).toBe(true);
  });

  it('accepts an edited query only when it still lexes to the builder grammar', () => {
    const random = seededRandom(0xf0e);
    const violations: string[] = [];
    let accepted = 0;
    let rejected = 0;
    for (let run = 0; run < RUNS; run += 1) {
      let text = randomQuery(random);
      for (let edits = intBetween(random, 1, 3); edits > 0; edits -= 1) {
        text = mutate(random, text);
      }
      if (!isBuilderCql(text)) {
        rejected += 1;
        continue;
      }
      accepted += 1;
      const outcome = attempt(() => lex(text));
      if (outcome.tokens === undefined || !isBuilderShape(outcome.tokens)) violations.push(text);
    }
    expect(violations.slice(0, 3)).toEqual([]);
    // Edits inside literals keep some queries valid; most edits must break the shape.
    expect(accepted).toBeGreaterThan(0);
    expect(rejected).toBeGreaterThan(RUNS / 2);
  });

  it('rejects raw CQL spliced after any builder query', () => {
    const random = seededRandom(0x5911ce);
    const splices = [' OR type = "blogpost"', ' OR space = "HR"', ') OR (id = "1"', ', id = "1"'];
    for (let run = 0; run < RUNS / 5; run += 1) {
      const query = randomQuery(random);
      expect(isBuilderCql(`${query}${pick(random, splices)}`)).toBe(false);
    }
  });
});
