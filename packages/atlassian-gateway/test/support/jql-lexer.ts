/**
 * Reference JQL lexing for tests (S15-DR-020): an independent reading of JQL, not the builder's
 * own code, shared by the builder property runs and the security suite.
 */

export type Token =
  | { readonly kind: 'STRING'; readonly value: string }
  | { readonly kind: 'WORD' | 'OP' | 'PUNCT'; readonly value: string };

/**
 * A reference JQL lexer: double-quoted literals with backslash escapes, operators, punctuation and
 * bare words. Anything else (a stray quote, an unterminated literal) throws.
 */
export function tokenize(text: string): Token[] {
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
export function luceneUnescape(text: string): string | null {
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

export const str = (value: string): Token => ({ kind: 'STRING', value });
export const word = (value: string): Token => ({ kind: 'WORD', value });
export const punct = (value: string): Token => ({ kind: 'PUNCT', value });
