/**
 * Reference CQL lexing for tests (S15-DR-020): an independent reading of CQL, not the builder's
 * own code, shared by the builder property runs and the security suite.
 */

export type Token =
  | { readonly kind: 'word'; readonly value: string }
  | { readonly kind: 'op'; readonly value: string }
  | { readonly kind: 'punct'; readonly value: string }
  | { readonly kind: 'string'; readonly value: string };

export const word = (value: string): Token => ({ kind: 'word', value });
export const op = (value: string): Token => ({ kind: 'op', value });
export const punct = (value: string): Token => ({ kind: 'punct', value });
export const str = (value: string): Token => ({ kind: 'string', value });

/** A minimal CQL lexer: double-quoted literals with backslash escapes, words, `=`/`~`, `(),`. */
export function lex(input: string): Token[] {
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
