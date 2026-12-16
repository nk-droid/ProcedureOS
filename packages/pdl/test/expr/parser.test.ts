import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { countNodes, type ExprNode } from '../../src/expr/ast.js';
import { EXPR_LIMITS, lex } from '../../src/expr/lexer.js';
import { parseExpression } from '../../src/expr/parser.js';
import { exprHash, printExpression } from '../../src/expr/printer.js';
import { exprNode } from './arbitraries.js';

function parse(src: string): ExprNode {
  const result = parseExpression(src);
  expect(result.diagnostics).toEqual([]);
  if (result.ast === undefined) throw new Error(`no ast for ${src}`);
  return result.ast;
}

function failure(src: string) {
  const result = parseExpression(src);
  expect(result.ast).toBeUndefined();
  expect(result.diagnostics).toHaveLength(1);
  const [diagnostic] = result.diagnostics;
  if (diagnostic === undefined) throw new Error('missing diagnostic');
  return diagnostic;
}

describe('parseExpression and printExpression (T06-012)', () => {
  it('round-trips parse(print(ast)) for 10,000 generated ASTs', () => {
    fc.assert(
      fc.property(exprNode(), (ast) => {
        const printed = printExpression(ast);
        fc.pre(countNodes(ast) <= EXPR_LIMITS.astNodes);
        fc.pre(printed.length <= EXPR_LIMITS.sourceChars);
        fc.pre(lex(printed).tokens.length <= EXPR_LIMITS.tokens);
        expect(parseExpression(printed)).toMatchObject({ ast, diagnostics: [] });
      }),
      { numRuns: 10_000 },
    );
  });

  it('prints canonically, so equivalent sources share a hash', () => {
    const a = parse('( a.b==1 )and(not c)');
    const b = parse('a.b == 1 and not c');
    expect(printExpression(a)).toBe('a.b == 1 and not c');
    expect(exprHash(a)).toBe(exprHash(b));
  });

  it.each([
    ['a or b and c', { k: 'or' }],
    ['not a == b', { k: 'not', e: { k: 'cmp' } }],
    ['-x.y * 2', { k: 'arith', op: '*', l: { k: 'neg' } }],
    ['1 - 2 - 3', { k: 'arith', op: '-', l: { k: 'arith', op: '-' } }],
    ['a and b and c', { k: 'and', es: [{}, {}, {}] }],
    ['(a and b) and c', { k: 'and', es: [{ k: 'and' }, { k: 'path' }] }],
    ['x not in [1, 2]', { k: 'in', neg: true }],
    ['x is not null', { k: 'isnull', neg: true }],
    ['007 + 3.140', { l: { v: '7' }, r: { t: 'decimal', v: '3.14' } }],
    ['nodes.n1.output.items[0]', { k: 'path', root: 'nodes', segs: ['n1', 'output', 'items', 0] }],
    ['any(xs, x -> x > 1)', { k: 'call', args: [{}, { k: 'lambda', param: 'x' }] }],
  ])('parses %s with the documented precedence', (src, shape) => {
    expect(parse(src)).toMatchObject(shape);
  });

  it('rejects comparison with null and offers "is null" as the fix (S06-DR-030)', () => {
    expect(failure('x == null')).toEqual({
      code: 'NULL_COMPARISON_FORBIDDEN',
      params: {},
      start: 0,
      end: 9,
      replacement: 'x is null',
    });
    expect(failure('a and q.f != null').replacement).toBe('a and q.f is not null');
    expect(failure('null == x.y').replacement).toBe('x.y is null');
  });

  it.each([
    ['a < b < c', 'comparisons do not chain'],
    ["'unterminated", 'unterminated string'],
    ['"line\nbreak"', 'unterminated string'],
    ['café == 1', 'only ASCII'],
    ['x = 1', 'use =='],
    ['a.b(1)', 'only builtin functions'],
    ['size(x -> x)', 'lambda is only allowed'],
    ['1.', 'expected'],
    ['9007199254740992', 'out of range'],
    ['_x', 'names start with a letter'],
    ["'\\q'", 'escape'],
    ['(a', 'expected ")"'],
    ['', 'expected a value'],
  ])('reports a syntax error for %j', (src, detail) => {
    const diagnostic = failure(src);
    expect(diagnostic.code).toBe('EXPR_SYNTAX_ERROR');
    expect(diagnostic.params['detail']).toContain(detail);
  });

  it('rejects unknown functions with a suggestion and reserved words', () => {
    expect(failure('sizee(x)')).toMatchObject({
      code: 'EXPR_UNKNOWN_FUNCTION',
      params: { name: 'sizee', suggestion: 'size' },
    });
    expect(failure('constructor == 1')).toMatchObject({ code: 'RESERVED_IDENTIFIER' });
    expect(failure('a.__proto__')).toMatchObject({ code: 'RESERVED_IDENTIFIER' });
  });

  it.each([
    ['source length', 'a'.repeat(EXPR_LIMITS.sourceChars + 1)],
    ['token count', Array.from({ length: 600 }, () => 'a').join(' + ')],
    ['syntax tree size', Array.from({ length: 200 }, () => '1 + 1').join(' + ')],
    ['nesting depth', `${'('.repeat(40)}a${')'.repeat(40)}`],
    ['string literal length', `'${'s'.repeat(EXPR_LIMITS.stringChars + 1)}'`],
    ['list length', `[${Array.from({ length: 101 }, () => '1').join(', ')}]`],
    ['lambda nesting', 'any(a, x -> any(b, y -> any(c, z -> z)))'],
  ])('enforces the %s limit (S06-DR-027)', (limit, src) => {
    expect(failure(src)).toMatchObject({ code: 'EXPR_LIMIT_EXCEEDED', params: { limit } });
  });
});
