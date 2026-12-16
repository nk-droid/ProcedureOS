import fc from 'fast-check';
import type { ArithOp, CmpOp, ExprNode } from '../../src/expr/ast.js';
import { KEYWORDS, RESERVED_WORDS } from '../../src/expr/lexer.js';
import { BUILTIN_FUNCTIONS, LAMBDA_FUNCTIONS } from '../../src/expr/names.js';

const MAX_SAFE = BigInt(Number.MAX_SAFE_INTEGER);

export const identifier = fc
  .stringMatching(/^[A-Za-z][A-Za-z0-9_]{0,6}$/)
  .filter((name) => !KEYWORDS.has(name) && !RESERVED_WORDS.has(name));

const integerText = fc.bigInt(0n, MAX_SAFE).map(String);
const decimalText = fc
  .tuple(integerText, fc.stringMatching(/^(?:\d{0,5}[1-9])?$/))
  .map(([whole, fraction]) => (fraction === '' ? whole : `${whole}.${fraction}`));

const literal: fc.Arbitrary<ExprNode> = fc.oneof(
  integerText.map((v): ExprNode => ({ k: 'lit', t: 'integer', v })),
  decimalText.map((v): ExprNode => ({ k: 'lit', t: 'decimal', v })),
  fc.string({ maxLength: 8, unit: 'binary' }).map((v): ExprNode => ({ k: 'lit', t: 'string', v })),
  fc.boolean().map((v): ExprNode => ({ k: 'lit', t: 'boolean', v })),
);

const path: fc.Arbitrary<ExprNode> = fc.record({
  k: fc.constant('path' as const),
  root: identifier,
  segs: fc.array(fc.oneof(identifier, fc.nat(1_000)), { maxLength: 3 }),
});

const CMP_OPS: readonly CmpOp[] = ['==', '!=', '<', '<=', '>', '>='];
const ARITH_OPS: readonly ArithOp[] = ['+', '-', '*', '/', '%'];
const PLAIN_FUNCTIONS = BUILTIN_FUNCTIONS.filter((name) => !LAMBDA_FUNCTIONS.has(name));

/** Canonical ASTs within the static limits: what the parser can return. */
export function exprNode(depth = 5, lambdas = 0): fc.Arbitrary<ExprNode> {
  if (depth <= 0) return fc.oneof(literal, path);
  const sub = exprNode(depth - 1, lambdas);
  const many = fc.array(sub, { minLength: 2, maxLength: 3 });
  const options: fc.Arbitrary<ExprNode>[] = [
    literal,
    path,
    sub.map((e): ExprNode => ({ k: 'not', e })),
    sub.map((e): ExprNode => ({ k: 'neg', e })),
    many.map((es): ExprNode => ({ k: 'and', es })),
    many.map((es): ExprNode => ({ k: 'or', es })),
    fc
      .tuple(fc.constantFrom(...CMP_OPS), sub, sub)
      .map(([op, l, r]): ExprNode => ({ k: 'cmp', op, l, r })),
    fc.tuple(fc.boolean(), sub, sub).map(([neg, l, r]): ExprNode => ({ k: 'in', neg, l, r })),
    fc.tuple(fc.boolean(), sub).map(([neg, e]): ExprNode => ({ k: 'isnull', neg, e })),
    fc
      .tuple(sub, fc.string({ maxLength: 6 }))
      .map(([e, pattern]): ExprNode => ({ k: 'matches', e, pattern })),
    fc
      .tuple(fc.constantFrom(...ARITH_OPS), sub, sub)
      .map(([op, l, r]): ExprNode => ({ k: 'arith', op, l, r })),
    fc.array(sub, { maxLength: 3 }).map((items): ExprNode => ({ k: 'list', items })),
    fc
      .tuple(fc.constantFrom(...PLAIN_FUNCTIONS), fc.array(sub, { maxLength: 3 }))
      .map(([fn, args]): ExprNode => ({ k: 'call', fn, args })),
  ];
  if (lambdas < 2) {
    const body = exprNode(depth - 1, lambdas + 1);
    options.push(
      fc
        .tuple(fc.constantFrom(...LAMBDA_FUNCTIONS), sub, identifier, body)
        .map(([fn, list, param, b]): ExprNode => ({
          k: 'call',
          fn,
          args: [list, { k: 'lambda', param, body: b }],
        })),
    );
  }
  return fc.oneof({ depthSize: 'small' }, ...options);
}
