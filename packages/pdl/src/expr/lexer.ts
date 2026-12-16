import type { ExprDiagnostic } from './ast.js';

/** Expression lexer (design §4.4.1, S06-DR-026/027, T06-012). ASCII only. */

export type TokenKind = 'ident' | 'kw' | 'int' | 'dec' | 'str' | 'op' | 'eof';

export type Token = {
  readonly kind: TokenKind;
  /** Source text, or the decoded value for strings. */
  readonly text: string;
  readonly start: number;
  readonly end: number;
};

export const KEYWORDS: ReadonlySet<string> = new Set([
  'and',
  'or',
  'not',
  'in',
  'is',
  'null',
  'true',
  'false',
  'matches',
]);

/** Reserved words (S06-DR-034); never valid as names. */
export const RESERVED_WORDS: ReadonlySet<string> = new Set([
  'if',
  'then',
  'else',
  'let',
  'fn',
  'function',
  'return',
  'import',
  'this',
  'self',
  'new',
  'globalThis',
  'window',
  'process',
  'require',
  '__proto__',
  'constructor',
  'prototype',
]);

export const EXPR_LIMITS = {
  sourceChars: 4_096,
  tokens: 1_024,
  astNodes: 256,
  depth: 32,
  stringChars: 1_024,
  listItems: 100,
  lambdaNesting: 2,
} as const;

const OPERATORS = [
  '->',
  '==',
  '!=',
  '<=',
  '>=',
  '<',
  '>',
  '+',
  '-',
  '*',
  '/',
  '%',
  '(',
  ')',
  '[',
  ']',
  ',',
  '.',
];

export type LexResult = { tokens: Token[]; diagnostic?: ExprDiagnostic };

function isDigit(c: string | undefined): boolean {
  return c !== undefined && c >= '0' && c <= '9';
}

function isIdentStart(c: string | undefined): boolean {
  return c !== undefined && ((c >= 'a' && c <= 'z') || (c >= 'A' && c <= 'Z') || c === '_');
}

function isIdentPart(c: string | undefined): boolean {
  return isIdentStart(c) || isDigit(c);
}

function syntax(detail: string, start: number, end: number): ExprDiagnostic {
  return { code: 'EXPR_SYNTAX_ERROR', params: { detail }, start, end };
}

const ESCAPES: Readonly<Record<string, string>> = {
  '\\': '\\',
  "'": "'",
  '"': '"',
  n: '\n',
  t: '\t',
};

function readString(src: string, start: number): { token?: Token; diagnostic?: ExprDiagnostic } {
  const quote = src[start];
  let value = '';
  let i = start + 1;
  for (;;) {
    const c = src[i];
    if (c === undefined || c === '\n' || c === '\r') {
      return { diagnostic: syntax('unterminated string', start, i) };
    }
    if (c === quote) break;
    if (c === '\\') {
      const e = src[i + 1];
      if (e === 'u') {
        const hex = src.slice(i + 2, i + 6);
        if (!/^[0-9A-Fa-f]{4}$/.test(hex))
          return { diagnostic: syntax('bad \\u escape', i, i + 2) };
        value += String.fromCharCode(Number.parseInt(hex, 16));
        i += 6;
        continue;
      }
      const decoded = e === undefined ? undefined : ESCAPES[e];
      if (decoded === undefined) return { diagnostic: syntax('unknown escape', i, i + 2) };
      value += decoded;
      i += 2;
      continue;
    }
    value += c;
    i += 1;
  }
  return { token: { kind: 'str', text: value, start, end: i + 1 } };
}

/** Splits `src` into tokens; stops at the first error. */
export function lex(src: string): LexResult {
  const tokens: Token[] = [];
  let i = 0;
  while (i < src.length) {
    const c = src[i];
    if (c === ' ' || c === '\t' || c === '\n' || c === '\r') {
      i += 1;
      continue;
    }
    if (tokens.length >= EXPR_LIMITS.tokens) {
      return {
        tokens,
        diagnostic: {
          code: 'EXPR_LIMIT_EXCEEDED',
          params: { limit: 'token count', max: EXPR_LIMITS.tokens },
          start: i,
          end: src.length,
        },
      };
    }
    const start = i;
    if (isIdentStart(c)) {
      while (isIdentPart(src[i])) i += 1;
      const text = src.slice(start, i);
      if (RESERVED_WORDS.has(text)) {
        return {
          tokens,
          diagnostic: { code: 'RESERVED_IDENTIFIER', params: { name: text }, start, end: i },
        };
      }
      if (text.startsWith('_'))
        return { tokens, diagnostic: syntax('names start with a letter', start, i) };
      tokens.push({ kind: KEYWORDS.has(text) ? 'kw' : 'ident', text, start, end: i });
      continue;
    }
    if (isDigit(c)) {
      while (isDigit(src[i])) i += 1;
      let kind: TokenKind = 'int';
      if (src[i] === '.' && isDigit(src[i + 1])) {
        i += 1;
        while (isDigit(src[i])) i += 1;
        kind = 'dec';
      }
      if (isIdentStart(src[i]))
        return { tokens, diagnostic: syntax('malformed number', start, i + 1) };
      tokens.push({ kind, text: src.slice(start, i), start, end: i });
      continue;
    }
    if (c === "'" || c === '"') {
      const read = readString(src, start);
      if (read.token === undefined)
        return { tokens, ...(read.diagnostic ? { diagnostic: read.diagnostic } : {}) };
      if (read.token.text.length > EXPR_LIMITS.stringChars) {
        return {
          tokens,
          diagnostic: {
            code: 'EXPR_LIMIT_EXCEEDED',
            params: { limit: 'string literal length', max: EXPR_LIMITS.stringChars },
            start,
            end: read.token.end,
          },
        };
      }
      tokens.push(read.token);
      i = read.token.end;
      continue;
    }
    const op = OPERATORS.find((candidate) => src.startsWith(candidate, i));
    if (op !== undefined) {
      tokens.push({ kind: 'op', text: op, start, end: i + op.length });
      i += op.length;
      continue;
    }
    const code = src.codePointAt(i) ?? 0;
    const width = code > 0xffff ? 2 : 1;
    const detail =
      code > 0x7f
        ? 'only ASCII letters, digits and operators are allowed'
        : c === '='
          ? 'use == to compare'
          : `unexpected "${c ?? ''}"`;
    return { tokens, diagnostic: syntax(detail, start, start + width) };
  }
  tokens.push({ kind: 'eof', text: '', start: src.length, end: src.length });
  return { tokens };
}
