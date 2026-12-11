import { describe, expect, it } from 'vitest';
import { intBetween, seededRandom } from '../../test/support/prng.js';
import { GatewayError } from '../errors/gateway-error.js';
import { jql, jqlText } from './builder.js';
import type { JqlClause } from './builder.js';

/** Seeded property runs (S15-DR-020): no generated value escapes its quoted literal. */
const RUNS = 5_000;

/** Pieces chosen to break naive quoting: quotes, escapes, JQL syntax, Lucene operators, Unicode. */
const PIECES = [
  '"',
  '\\',
  '\\"',
  "'",
  ' ',
  '(',
  ')',
  ',',
  '=',
  '!=',
  '~',
  '*',
  '?',
  '[',
  ']',
  '{',
  '}',
  ':',
  '/',
  '+',
  '-',
  '&&',
  '||',
  '^',
  ' AND ',
  ' OR ',
  ' ORDER BY ',
  'NOT ',
  'EMPTY',
  'project',
  'a',
  'Z',
  '0',
  'é',
  'ß',
  '漢',
  '😀',
];
/** Characters the builder must refuse; drawn rarely so most values stay valid. */
const UNSAFE_PIECES = [
  '\n',
  '\t',
  '\r',
  '\u0000',
  '\u007f',
  '\u0085',
  '\u2028',
  '\u2029',
  '\ud800',
  '\udc00',
];

function randomValue(random: () => number, maxPieces: number): string {
  const count = intBetween(random, 0, maxPieces);
  let value = '';
  for (let i = 0; i < count; i += 1) {
    const pool = random() < 0.02 ? UNSAFE_PIECES : PIECES;
    value += pool[intBetween(random, 0, pool.length - 1)]!;
  }
  return value;
}

const UNSAFE = /[\p{Cc}\p{Zl}\p{Zp}\p{Cs}]/u;
const isSafe = (value: string, max: number): boolean =>
  value.length >= 1 && value.length <= max && !UNSAFE.test(value);

type Token =
  | { readonly kind: 'STRING'; readonly value: string }
  | { readonly kind: 'WORD' | 'OP' | 'PUNCT'; readonly value: string };

/**
 * A reference JQL lexer: double-quoted literals with backslash escapes, operators, punctuation and
 * bare words. Anything else (a stray quote, an unterminated literal) throws.
 */
function tokenize(text: string): Token[] {
  const tokens: Token[] = [];
  let i = 0;
  while (i < text.length) {
    const c = text[i]!;
    if (c === ' ') {
      i += 1;
      continue;
    }
    if (c === '"') {
      let value = '';
      i += 1;
      for (;;) {
        if (i >= text.length) throw new Error('unterminated literal');
        const d = text[i]!;
        if (d === '\\') {
          if (i + 1 >= text.length) throw new Error('dangling escape');
          value += text[i + 1]!;
          i += 2;
        } else if (d === '"') {
          i += 1;
          break;
        } else {
          value += d;
          i += 1;
        }
      }
      tokens.push({ kind: 'STRING', value });
      continue;
    }
    if (c === '(' || c === ')' || c === ',') {
      tokens.push({ kind: 'PUNCT', value: c });
      i += 1;
      continue;
    }
    const rest = text.slice(i);
    const op = /^(?:!=|>=|<=|!~|=|>|<|~)/.exec(rest);
    if (op !== null) {
      tokens.push({ kind: 'OP', value: op[0] });
      i += op[0].length;
      continue;
    }
    const word = /^[A-Za-z0-9_.[\]]+/.exec(rest);
    if (word === null) throw new Error(`unexpected character at ${String(i)}`);
    tokens.push({ kind: 'WORD', value: word[0] });
    i += word[0].length;
  }
  return tokens;
}

const LUCENE = new Set('\\+-&|!(){}[]^~*?:"/');

/** Undoes Lucene escaping; `null` when a Lucene operator appears unescaped. */
function luceneUnescape(text: string): string | null {
  let out = '';
  for (let i = 0; i < text.length; i += 1) {
    const c = text[i]!;
    if (c === '\\') {
      const next = text[i + 1];
      if (next === undefined || !LUCENE.has(next)) return null;
      out += next;
      i += 1;
    } else if (LUCENE.has(c)) {
      return null;
    } else {
      out += c;
    }
  }
  return out;
}

const str = (value: string): Token => ({ kind: 'STRING', value });
const word = (value: string): Token => ({ kind: 'WORD', value });
const punct = (value: string): Token => ({ kind: 'PUNCT', value });

function renderOrError(build: () => JqlClause): { text: string } | { error: unknown } {
  try {
    return { text: jqlText(jql.query(build())) };
  } catch (error) {
    return { error };
  }
}

const isValidationError = (error: unknown): boolean =>
  error instanceof GatewayError && error.code === 'VALIDATION_FAILED';

describe('jql builder properties (S15-DR-020)', () => {
  it('keeps every compared value inside one literal that decodes to it', () => {
    const random = seededRandom(0x51a7);
    const failures: string[] = [];
    let valid = 0;
    for (let run = 0; run < RUNS; run += 1) {
      const value = randomValue(random, 24);
      const result = renderOrError(() => jql.eq('summary', value));
      if ('error' in result) {
        if (isSafe(value, 255) || !isValidationError(result.error)) failures.push(value);
        continue;
      }
      valid += 1;
      const expected = [word('summary'), { kind: 'OP', value: '=' }, str(value)];
      if (!isSafe(value, 255) || JSON.stringify(tokenize(result.text)) !== JSON.stringify(expected))
        failures.push(value);
    }
    expect(failures.slice(0, 3)).toEqual([]);
    expect(valid).toBeGreaterThan(RUNS / 4);
    expect(RUNS - valid).toBeGreaterThan(RUNS / 10);
  });

  it('keeps every list value inside its own literal', () => {
    const random = seededRandom(0x1157);
    const failures: string[][] = [];
    for (let run = 0; run < RUNS; run += 1) {
      const values = Array.from({ length: intBetween(random, 1, 6) }, () => randomValue(random, 8));
      const result = renderOrError(() => jql.in('labels', values));
      const allSafe = values.every((v) => isSafe(v, 255));
      if ('error' in result) {
        if (allSafe || !isValidationError(result.error)) failures.push(values);
        continue;
      }
      const expected: Token[] = [word('labels'), word('in'), punct('(')];
      values.forEach((value, index) => {
        if (index > 0) expected.push(punct(','));
        expected.push(str(value));
      });
      expected.push(punct(')'));
      if (!allSafe || JSON.stringify(tokenize(result.text)) !== JSON.stringify(expected)) {
        failures.push(values);
      }
    }
    expect(failures.slice(0, 3)).toEqual([]);
  });

  it('keeps free text inside its literal with every Lucene operator escaped', () => {
    const random = seededRandom(0x7e47);
    const failures: string[] = [];
    let valid = 0;
    for (let run = 0; run < RUNS; run += 1) {
      const value = randomValue(random, 30);
      const result = renderOrError(() => jql.contains('text', value));
      if ('error' in result) {
        if (isSafe(value, 200) || !isValidationError(result.error)) failures.push(value);
        continue;
      }
      valid += 1;
      const tokens = tokenize(result.text);
      const literal = tokens[2];
      const ok =
        isSafe(value, 200) &&
        tokens.length === 3 &&
        JSON.stringify(tokens.slice(0, 2)) ===
          JSON.stringify([word('text'), { kind: 'OP', value: '~' }]) &&
        literal?.kind === 'STRING' &&
        luceneUnescape(literal.value) === value;
      if (!ok) failures.push(value);
    }
    expect(failures.slice(0, 3)).toEqual([]);
    expect(valid).toBeGreaterThan(RUNS / 4);
  });

  it('never lets a value leak into the structure of a nested query', () => {
    const random = seededRandom(0xc0de);
    const structural = new Set(['AND', 'OR', 'NOT', 'in', 'not', 'summary', 'labels', 'project']);
    const failures: string[] = [];

    /** A random clause tree over safe values; returns its leaf values in render order. */
    function tree(depth: number, leaves: string[]): JqlClause {
      const pick = intBetween(random, 0, depth >= 3 ? 1 : 4);
      const safe = (): string => {
        for (;;) {
          const value = randomValue(random, 6);
          if (isSafe(value, 255)) return value;
        }
      };
      if (pick === 0) {
        const value = safe();
        leaves.push(value);
        return jql.eq('summary', value);
      }
      if (pick === 1) {
        const values = [safe(), safe()];
        leaves.push(...values);
        return jql.notIn('labels', values);
      }
      if (pick === 2) return jql.not(tree(depth + 1, leaves));
      const children = Array.from({ length: intBetween(random, 2, 3) }, () =>
        tree(depth + 1, leaves),
      );
      return pick === 3 ? jql.and(...children) : jql.or(...children);
    }

    for (let run = 0; run < RUNS / 5; run += 1) {
      const leaves: string[] = [];
      const clause = tree(0, leaves);
      const tokens = tokenize(jqlText(jql.query(clause)));
      const strings = tokens.flatMap((t) => (t.kind === 'STRING' ? [t.value] : []));
      const stray = tokens.filter((t) => t.kind === 'WORD' && !structural.has(t.value));
      const depth = tokens.reduce(
        (level, t) => {
          if (t.kind !== 'PUNCT') return level;
          if (t.value === '(') return { now: level.now + 1, min: level.min };
          if (t.value === ')')
            return { now: level.now - 1, min: Math.min(level.min, level.now - 1) };
          return level;
        },
        { now: 0, min: 0 },
      );
      if (
        JSON.stringify(strings) !== JSON.stringify(leaves) ||
        stray.length > 0 ||
        depth.now !== 0 ||
        depth.min < 0
      ) {
        failures.push(jqlText(jql.query(clause)));
      }
    }
    expect(failures.slice(0, 3)).toEqual([]);
  });

  it('accepts only digit runs as bare numbers', () => {
    const random = seededRandom(0x1d5);
    const failures: string[] = [];
    for (let run = 0; run < RUNS; run += 1) {
      const raw =
        random() < 0.5 ? String(intBetween(random, 0, 1_000_000)) : randomValue(random, 4);
      const result = renderOrError(() => jql.eq('id', jql.number(raw)));
      const digitsOnly = /^[0-9]{1,20}$/.test(raw);
      if ('error' in result) {
        if (digitsOnly || !isValidationError(result.error)) failures.push(raw);
      } else if (result.text !== `id = ${raw}` || !digitsOnly) {
        failures.push(raw);
      }
    }
    expect(failures.slice(0, 3)).toEqual([]);
  });
});
