/**
 * Splits a SQL script into top-level statements for `-- pos:no-transaction` migrations, which
 * must run statement by statement (e.g. `CREATE INDEX CONCURRENTLY`). Understands single-quoted,
 * `E''`, double-quoted and dollar-quoted strings, line comments and nested block comments.
 */
export function splitSqlStatements(script: string): string[] {
  const statements: string[] = [];
  let start = 0;
  let i = 0;
  let hasCode = false;
  const n = script.length;

  const push = (end: number) => {
    if (hasCode) statements.push(script.slice(start, end).trim());
    start = end + 1;
    hasCode = false;
  };

  while (i < n) {
    const ch = script.charAt(i);
    const next = script.charAt(i + 1);
    if (ch === '-' && next === '-') {
      const eol = script.indexOf('\n', i);
      i = eol === -1 ? n : eol + 1;
    } else if (ch === '/' && next === '*') {
      let depth = 1;
      i += 2;
      while (i < n && depth > 0) {
        if (script.startsWith('/*', i)) {
          depth += 1;
          i += 2;
        } else if (script.startsWith('*/', i)) {
          depth -= 1;
          i += 2;
        } else {
          i += 1;
        }
      }
      if (depth > 0) throw new SyntaxError('unterminated block comment');
    } else if (ch === "'") {
      const escapes = i > 0 && /[eE]/.test(script.charAt(i - 1)) && !isWordChar(script, i - 2);
      i = skipQuoted(script, i, "'", escapes);
      hasCode = true;
    } else if (ch === '"') {
      i = skipQuoted(script, i, '"', false);
      hasCode = true;
    } else if (ch === '$' && !isWordChar(script, i - 1)) {
      const tag = /^\$([A-Za-z_][A-Za-z0-9_]*)?\$/.exec(script.slice(i));
      if (tag === null) {
        i += 1;
      } else {
        const close = script.indexOf(tag[0], i + tag[0].length);
        if (close === -1) throw new SyntaxError('unterminated dollar-quoted string');
        i = close + tag[0].length;
      }
      hasCode = true;
    } else if (ch === ';') {
      push(i);
      i += 1;
    } else {
      if (!/\s/.test(ch)) hasCode = true;
      i += 1;
    }
  }
  push(n);
  return statements;
}

function isWordChar(text: string, index: number): boolean {
  return index >= 0 && /[A-Za-z0-9_]/.test(text.charAt(index));
}

/** Index just past the closing quote; doubled quotes (and `\x` when `escapes`) stay inside. */
function skipQuoted(text: string, open: number, quote: string, escapes: boolean): number {
  let i = open + 1;
  while (i < text.length) {
    const ch = text.charAt(i);
    if (escapes && ch === '\\') {
      i += 2;
    } else if (ch === quote) {
      if (text.charAt(i + 1) === quote) {
        i += 2;
      } else {
        return i + 1;
      }
    } else {
      i += 1;
    }
  }
  throw new SyntaxError('unterminated quoted string');
}
