import { sha256Of, type Sha256 } from '@procedureos/contracts';
import type { ExprNode } from './ast.js';

/**
 * Canonical printer (T06-012): minimal parentheses, single-quoted strings, one space around
 * binary operators. `parseExpression(printExpression(ast))` yields `ast` again.
 */

const LEVEL = { or: 1, and: 2, not: 3, cmp: 4, add: 5, mul: 6, neg: 7, atom: 8 } as const;

function level(node: ExprNode): number {
  switch (node.k) {
    case 'or':
      return LEVEL.or;
    case 'and':
      return LEVEL.and;
    case 'not':
      return LEVEL.not;
    case 'cmp':
    case 'in':
    case 'isnull':
    case 'matches':
      return LEVEL.cmp;
    case 'arith':
      return node.op === '+' || node.op === '-' ? LEVEL.add : LEVEL.mul;
    case 'neg':
      return LEVEL.neg;
    case 'lambda':
      return 0;
    case 'lit':
    case 'path':
    case 'list':
    case 'call':
      return LEVEL.atom;
  }
}

/** A string literal in canonical single-quoted form. */
export function quoteString(value: string): string {
  let out = "'";
  for (let i = 0; i < value.length; i += 1) {
    const c = value[i] ?? '';
    const code = value.charCodeAt(i);
    if (c === "'" || c === '\\') out += `\\${c}`;
    else if (c === '\n') out += '\\n';
    else if (c === '\t') out += '\\t';
    else if (code < 0x20 || code === 0x7f || (code >= 0xd800 && code <= 0xdfff) || code > 0x7e) {
      out += `\\u${code.toString(16).padStart(4, '0')}`;
    } else out += c;
  }
  return `${out}'`;
}

function at(node: ExprNode, min: number): string {
  const text = print(node);
  return level(node) < min ? `(${text})` : text;
}

function print(node: ExprNode): string {
  switch (node.k) {
    case 'lit':
      if (node.t === 'boolean') return node.v ? 'true' : 'false';
      if (node.t === 'string') return quoteString(node.v);
      if (node.t === 'decimal') return node.v.includes('.') ? node.v : `${node.v}.0`;
      return node.v;
    case 'path':
      return (
        node.root +
        node.segs.map((seg) => (typeof seg === 'number' ? `[${String(seg)}]` : `.${seg}`)).join('')
      );
    case 'not':
      return `not ${at(node.e, LEVEL.not)}`;
    case 'neg':
      return `-${at(node.e, LEVEL.neg)}`;
    case 'and':
    case 'or': {
      const own = level(node);
      return node.es.map((e) => at(e, own + 1)).join(` ${node.k} `);
    }
    case 'cmp':
      return `${at(node.l, LEVEL.add)} ${node.op} ${at(node.r, LEVEL.add)}`;
    case 'in':
      return `${at(node.l, LEVEL.add)} ${node.neg ? 'not in' : 'in'} ${at(node.r, LEVEL.add)}`;
    case 'isnull':
      return `${at(node.e, LEVEL.add)} ${node.neg ? 'is not null' : 'is null'}`;
    case 'matches':
      return `${at(node.e, LEVEL.add)} matches ${quoteString(node.pattern)}`;
    case 'arith': {
      const own = level(node);
      return `${at(node.l, own)} ${node.op} ${at(node.r, own + 1)}`;
    }
    case 'list':
      return `[${node.items.map((item) => at(item, LEVEL.or)).join(', ')}]`;
    case 'call':
      return `${node.fn}(${node.args.map((arg) => (arg.k === 'lambda' ? print(arg) : at(arg, LEVEL.or))).join(', ')})`;
    case 'lambda':
      return `${node.param} -> ${at(node.body, LEVEL.or)}`;
  }
}

/** The canonical source of an expression. */
export function printExpression(node: ExprNode): string {
  return print(node);
}

/** Hash of the canonical form; equal for expressions that differ only in layout (T06-012). */
export function exprHash(node: ExprNode): Sha256 {
  return sha256Of(printExpression(node));
}
