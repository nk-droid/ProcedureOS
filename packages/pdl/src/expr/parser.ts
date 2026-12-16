import type { ArithOp, CmpOp, ExprDiagnostic, ExprNode, Span } from './ast.js';
import { countNodes } from './ast.js';
import { EXPR_LIMITS, lex, type Token } from './lexer.js';
import { BUILTIN_FUNCTIONS, BUILTINS, LAMBDA_FUNCTIONS } from './names.js';
import { nearestName } from '../schema/suggest.js';

/** Pratt parser for the expression grammar (design §4.4.1–4.4.2, T06-012). */

export type ParseExpressionResult = {
  readonly ast?: ExprNode;
  readonly spans: ReadonlyMap<ExprNode, Span>;
  readonly diagnostics: readonly ExprDiagnostic[];
};

class Stop extends Error {
  constructor(readonly diagnostic: ExprDiagnostic) {
    super(diagnostic.code);
  }
}

/** Binding powers, low → high (design §4.4.2). */
const BP = { or: 10, and: 20, not: 30, cmp: 40, add: 50, mul: 60, neg: 70 } as const;

const CMP_OPS: ReadonlySet<string> = new Set(['==', '!=', '<', '<=', '>', '>=']);
const MAX_SAFE = BigInt(Number.MAX_SAFE_INTEGER);

function canonicalInteger(text: string): string | null {
  const value = BigInt(text);
  return value > MAX_SAFE ? null : value.toString();
}

/** Canonical decimal literal text: no leading zeros (but one), no trailing fraction zeros. */
function canonicalDecimal(text: string): string {
  const [whole = '0', fraction = ''] = text.split('.');
  const integer = BigInt(whole).toString();
  const trimmed = fraction.replace(/0+$/, '');
  return trimmed === '' ? integer : `${integer}.${trimmed}`;
}

class Parser {
  readonly spans = new Map<ExprNode, Span>();
  #pos = 0;
  #depth = 0;
  #lambdas: string[] = [];

  constructor(
    readonly src: string,
    readonly tokens: readonly Token[],
  ) {}

  get #peek(): Token {
    return (
      this.tokens[this.#pos] ??
      this.tokens.at(-1) ?? { kind: 'eof', text: '', start: this.src.length, end: this.src.length }
    );
  }

  #next(): Token {
    const token = this.#peek;
    if (token.kind !== 'eof') this.#pos += 1;
    return token;
  }

  #is(kind: Token['kind'], text?: string, offset = 0): boolean {
    const token = this.tokens[this.#pos + offset];
    return token?.kind === kind && (text === undefined || token.text === text);
  }

  #accept(op: string): boolean {
    if (!this.#is('op', op)) return false;
    this.#next();
    return true;
  }

  #fail(detail: string, token: Token = this.#peek): never {
    const what = token.kind === 'eof' ? 'end of expression' : `"${token.text}"`;
    throw new Stop({
      code: 'EXPR_SYNTAX_ERROR',
      params: { detail: `${detail} (found ${what})` },
      start: token.start,
      end: Math.max(token.end, token.start + 1),
    });
  }

  #expect(kind: Token['kind'], text: string, detail: string): Token {
    if (!this.#is(kind, text)) this.#fail(detail);
    return this.#next();
  }

  #node<T extends ExprNode>(node: T, start: number, end: number): T {
    this.spans.set(node, { start, end });
    return node;
  }

  #span(node: ExprNode): Span {
    return this.spans.get(node) ?? { start: 0, end: 0 };
  }

  parseAll(): ExprNode {
    const ast = this.expression(0);
    if (!this.#is('eof')) this.#fail('expected an operator or the end');
    return ast;
  }

  expression(minBp: number): ExprNode {
    this.#depth += 1;
    if (this.#depth > EXPR_LIMITS.depth) {
      throw new Stop({
        code: 'EXPR_LIMIT_EXCEEDED',
        params: { limit: 'nesting depth', max: EXPR_LIMITS.depth },
        start: this.#peek.start,
        end: this.src.length,
      });
    }
    let left = this.#prefix();
    let chain: { k: 'and' | 'or'; es: ExprNode[] } | null = null;
    for (;;) {
      const token = this.#peek;
      const word = token.kind === 'kw' || token.kind === 'op' ? token.text : '';
      if ((word === 'or' || word === 'and') && BP[word] > minBp) {
        this.#next();
        const right = this.expression(BP[word]);
        if (chain !== null && chain.k === word) {
          chain.es.push(right);
          this.spans.set(left, { start: this.#span(left).start, end: this.#span(right).end });
          continue;
        }
        chain = { k: word, es: [left, right] };
        left = this.#node(chain, this.#span(left).start, this.#span(right).end);
        continue;
      }
      chain = null;
      if (BP.cmp > minBp && this.#isComparison()) {
        left = this.#comparison(left);
        if (this.#isComparison()) this.#fail('comparisons do not chain; join them with "and"');
        continue;
      }
      const arith = token.kind === 'op' ? this.#arithBp(token.text) : 0;
      if (arith > minBp) {
        this.#next();
        const right = this.expression(arith);
        const node = { k: 'arith', op: token.text as ArithOp, l: left, r: right } as const;
        left = this.#node(node, this.#span(left).start, this.#span(right).end);
        continue;
      }
      break;
    }
    this.#depth -= 1;
    return left;
  }

  #arithBp(text: string): number {
    if (text === '+' || text === '-') return BP.add;
    if (text === '*' || text === '/' || text === '%') return BP.mul;
    return 0;
  }

  #isComparison(): boolean {
    const token = this.#peek;
    if (token.kind === 'op') return CMP_OPS.has(token.text);
    if (token.kind !== 'kw') return false;
    if (token.text === 'in' || token.text === 'is' || token.text === 'matches') return true;
    return token.text === 'not' && this.#is('kw', 'in', 1);
  }

  #comparison(left: ExprNode): ExprNode {
    const start = this.#span(left).start;
    const token = this.#next();
    if (token.kind === 'op') {
      if (this.#is('kw', 'null')) this.#nullComparison(left, token);
      const right = this.expression(BP.cmp);
      const node = { k: 'cmp', op: token.text as CmpOp, l: left, r: right } as const;
      return this.#node(node, start, this.#span(right).end);
    }
    if (token.text === 'in' || token.text === 'not') {
      if (token.text === 'not') this.#next();
      const right = this.expression(BP.cmp);
      return this.#node(
        { k: 'in', neg: token.text === 'not', l: left, r: right },
        start,
        this.#span(right).end,
      );
    }
    if (token.text === 'is') {
      const neg = this.#is('kw', 'not');
      if (neg) this.#next();
      const end = this.#expect('kw', 'null', 'expected "null" after "is"').end;
      return this.#node({ k: 'isnull', neg, e: left }, start, end);
    }
    const pattern = this.#peek;
    if (pattern.kind !== 'str') this.#fail('"matches" takes a string literal pattern');
    this.#next();
    return this.#node({ k: 'matches', e: left, pattern: pattern.text }, start, pattern.end);
  }

  #nullComparison(left: ExprNode, op: Token): never {
    const nullToken = this.#peek;
    const lhs = this.src.slice(this.#span(left).start, this.#span(left).end);
    const fixed = `${lhs} ${op.text === '==' ? 'is null' : 'is not null'}`;
    const replacement =
      this.src.slice(0, this.#span(left).start) + fixed + this.src.slice(nullToken.end);
    throw new Stop({
      code: 'NULL_COMPARISON_FORBIDDEN',
      params: {},
      start: this.#span(left).start,
      end: nullToken.end,
      replacement,
    });
  }

  #prefix(): ExprNode {
    const token = this.#next();
    const { start } = token;
    if (token.kind === 'kw') {
      if (token.text === 'not') {
        const e = this.expression(BP.not);
        return this.#node({ k: 'not', e }, start, this.#span(e).end);
      }
      if (token.text === 'true' || token.text === 'false') {
        return this.#node({ k: 'lit', t: 'boolean', v: token.text === 'true' }, start, token.end);
      }
      if (token.text === 'null' && (this.#is('op', '==') || this.#is('op', '!='))) {
        const op = this.#next();
        const right = this.expression(BP.cmp);
        const { end } = this.#span(right);
        const rhs = this.src.slice(this.#span(right).start, end);
        const fixed = `${rhs} ${op.text === '==' ? 'is null' : 'is not null'}`;
        const replacement = this.src.slice(0, start) + fixed + this.src.slice(end);
        throw new Stop({ code: 'NULL_COMPARISON_FORBIDDEN', params: {}, start, end, replacement });
      }
      this.#fail(
        token.text === 'null'
          ? '"null" is only allowed after "is" or "is not"'
          : 'expected a value',
        token,
      );
    }
    if (token.kind === 'int') {
      const v = canonicalInteger(token.text);
      if (v === null) this.#fail('integer literal is out of range', token);
      return this.#node({ k: 'lit', t: 'integer', v }, start, token.end);
    }
    if (token.kind === 'dec') {
      return this.#node(
        { k: 'lit', t: 'decimal', v: canonicalDecimal(token.text) },
        start,
        token.end,
      );
    }
    if (token.kind === 'str')
      return this.#node({ k: 'lit', t: 'string', v: token.text }, start, token.end);
    if (token.kind === 'op') {
      if (token.text === '-') {
        const e = this.expression(BP.neg);
        return this.#node({ k: 'neg', e }, start, this.#span(e).end);
      }
      if (token.text === '(') {
        const e = this.expression(0);
        const close = this.#expect('op', ')', 'expected ")"');
        this.spans.set(e, { start, end: close.end });
        return e;
      }
      if (token.text === '[') return this.#list(start);
    }
    if (token.kind === 'ident') {
      if (this.#is('op', '(')) return this.#call(token);
      return this.#path(token);
    }
    return this.#fail('expected a value', token);
  }

  #list(start: number): ExprNode {
    const items: ExprNode[] = [];
    if (!this.#is('op', ']')) {
      do {
        items.push(this.expression(0));
        if (items.length > EXPR_LIMITS.listItems) {
          throw new Stop({
            code: 'EXPR_LIMIT_EXCEEDED',
            params: { limit: 'list length', max: EXPR_LIMITS.listItems },
            start,
            end: this.#peek.end,
          });
        }
      } while (this.#accept(','));
    }
    const close = this.#expect('op', ']', 'expected "]" or ","');
    return this.#node({ k: 'list', items }, start, close.end);
  }

  #call(name: Token): ExprNode {
    if (!BUILTINS.has(name.text)) {
      const suggestion = nearestName(name.text, BUILTIN_FUNCTIONS);
      throw new Stop({
        code: 'EXPR_UNKNOWN_FUNCTION',
        params: { name: name.text, ...(suggestion === undefined ? {} : { suggestion }) },
        start: name.start,
        end: name.end,
      });
    }
    this.#next();
    const args: ExprNode[] = [];
    if (!this.#is('op', ')')) {
      do {
        const lambdaAllowed = LAMBDA_FUNCTIONS.has(name.text) && args.length === 1;
        if (this.#is('ident') && this.#is('op', '->', 1)) {
          if (!lambdaAllowed)
            this.#fail(
              'a lambda is only allowed as the second argument of any, all, none or countIf',
            );
          args.push(this.#lambda());
        } else {
          args.push(this.expression(0));
        }
      } while (this.#accept(','));
    }
    const close = this.#expect('op', ')', 'expected ")" or ","');
    return this.#node({ k: 'call', fn: name.text, args }, name.start, close.end);
  }

  #lambda(): ExprNode {
    const param = this.#next();
    this.#next();
    if (this.#lambdas.length >= EXPR_LIMITS.lambdaNesting) {
      throw new Stop({
        code: 'EXPR_LIMIT_EXCEEDED',
        params: { limit: 'lambda nesting', max: EXPR_LIMITS.lambdaNesting },
        start: param.start,
        end: param.end,
      });
    }
    this.#lambdas.push(param.text);
    const body = this.expression(0);
    this.#lambdas.pop();
    return this.#node({ k: 'lambda', param: param.text, body }, param.start, this.#span(body).end);
  }

  #path(root: Token): ExprNode {
    const segs: (string | number)[] = [];
    let end = root.end;
    for (;;) {
      if (this.#is('op', '.')) {
        this.#next();
        const member = this.#peek;
        if (member.kind !== 'ident') this.#fail('expected a field name after "."');
        this.#next();
        segs.push(member.text);
        end = member.end;
      } else if (this.#is('op', '[')) {
        this.#next();
        const index = this.#peek;
        if (index.kind !== 'int') this.#fail('an index is a non-negative integer literal');
        this.#next();
        const value = canonicalInteger(index.text);
        if (value === null) this.#fail('index is out of range', index);
        segs.push(Number(value));
        end = this.#expect('op', ']', 'expected "]"').end;
      } else {
        break;
      }
    }
    if (this.#is('op', '(')) this.#fail('only builtin functions can be called');
    return this.#node({ k: 'path', root: root.text, segs }, root.start, end);
  }
}

/** Parses an expression; on error returns one diagnostic and no AST. */
export function parseExpression(src: string): ParseExpressionResult {
  if (src.length > EXPR_LIMITS.sourceChars) {
    return {
      spans: new Map(),
      diagnostics: [
        {
          code: 'EXPR_LIMIT_EXCEEDED',
          params: { limit: 'source length', max: EXPR_LIMITS.sourceChars },
          start: 0,
          end: src.length,
        },
      ],
    };
  }
  const lexed = lex(src);
  if (lexed.diagnostic !== undefined) return { spans: new Map(), diagnostics: [lexed.diagnostic] };
  const parser = new Parser(src, lexed.tokens);
  try {
    const ast = parser.parseAll();
    if (countNodes(ast) > EXPR_LIMITS.astNodes) {
      return {
        spans: parser.spans,
        diagnostics: [
          {
            code: 'EXPR_LIMIT_EXCEEDED',
            params: { limit: 'syntax tree size', max: EXPR_LIMITS.astNodes },
            start: 0,
            end: src.length,
          },
        ],
      };
    }
    return { ast, spans: parser.spans, diagnostics: [] };
  } catch (error) {
    if (error instanceof Stop) return { spans: parser.spans, diagnostics: [error.diagnostic] };
    throw error;
  }
}
