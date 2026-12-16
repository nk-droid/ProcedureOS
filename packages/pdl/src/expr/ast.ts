import type { PdlDiagnosticCode } from '../common/diagnostic-codes.js';

/** Expression AST (design §4.7 `ExprNode`, IF-20). Source positions live in a side table. */

export type CmpOp = '==' | '!=' | '<' | '<=' | '>' | '>=';
export type ArithOp = '+' | '-' | '*' | '/' | '%';
export type PathSegment = string | number;

export type ExprNode =
  | { readonly k: 'lit'; readonly t: 'string' | 'integer' | 'decimal'; readonly v: string }
  | { readonly k: 'lit'; readonly t: 'boolean'; readonly v: boolean }
  | { readonly k: 'path'; readonly root: string; readonly segs: readonly PathSegment[] }
  | { readonly k: 'not' | 'neg'; readonly e: ExprNode }
  | { readonly k: 'and' | 'or'; readonly es: readonly ExprNode[] }
  | { readonly k: 'cmp'; readonly op: CmpOp; readonly l: ExprNode; readonly r: ExprNode }
  | { readonly k: 'in'; readonly neg: boolean; readonly l: ExprNode; readonly r: ExprNode }
  | { readonly k: 'isnull'; readonly neg: boolean; readonly e: ExprNode }
  | { readonly k: 'matches'; readonly e: ExprNode; readonly pattern: string }
  | { readonly k: 'arith'; readonly op: ArithOp; readonly l: ExprNode; readonly r: ExprNode }
  | { readonly k: 'list'; readonly items: readonly ExprNode[] }
  | { readonly k: 'call'; readonly fn: string; readonly args: readonly ExprNode[] }
  | { readonly k: 'lambda'; readonly param: string; readonly body: ExprNode };

/** Half-open UTF-16 offsets into the expression source. */
export type Span = { readonly start: number; readonly end: number };

/** Spans of parsed nodes (absent for synthesized nodes). */
export type SpanTable = ReadonlyMap<ExprNode, Span>;

/** A diagnostic about an expression, positioned within its source string. */
export type ExprDiagnostic = {
  readonly code: PdlDiagnosticCode;
  readonly params: Readonly<Record<string, string | number>>;
  readonly start: number;
  readonly end: number;
  /** The whole expression rewritten as the suggested fix, when there is one. */
  readonly replacement?: string;
};

/** Children in evaluation order. */
export function children(node: ExprNode): readonly ExprNode[] {
  switch (node.k) {
    case 'lit':
    case 'path':
      return [];
    case 'not':
    case 'neg':
    case 'isnull':
    case 'matches':
      return [node.e];
    case 'and':
    case 'or':
      return node.es;
    case 'cmp':
    case 'in':
    case 'arith':
      return [node.l, node.r];
    case 'list':
      return node.items;
    case 'call':
      return node.args;
    case 'lambda':
      return [node.body];
  }
}

/** Number of nodes in the tree. */
export function countNodes(node: ExprNode): number {
  let count = 0;
  const stack: ExprNode[] = [node];
  for (let current = stack.pop(); current !== undefined; current = stack.pop()) {
    count += 1;
    stack.push(...children(current));
  }
  return count;
}
