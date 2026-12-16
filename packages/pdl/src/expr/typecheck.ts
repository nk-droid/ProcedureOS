import { pdlDiagnostic } from '../common/diagnostic-codes.js';
import type { Diagnostic, DiagnosticEdit, RangeResolver } from '../common/diagnostic.js';
import { nearestName } from '../schema/suggest.js';
import type { ExprDiagnostic, ExprNode, SpanTable } from './ast.js';
import { parseDecimal } from './decimal.js';
import { parseExpression } from './parser.js';
import { printExpression } from './printer.js';
import { compileRegex } from './regex.js';
import type { RootKind, TypeScope } from './scope.js';
import { parseDatetime, parseDuration } from './time.js';
import {
  ANY,
  arrayOf,
  BOOLEAN,
  DATETIME,
  DECIMAL,
  displayType,
  DURATION,
  INTEGER,
  isNumeric,
  isTri,
  STRING,
  TRIBOOL,
  withNullable,
  type ExprType,
} from './types.js';

/** Where an expression is used: guards must be logical (S06-DR-036). */
export type ExprPosition = 'GUARD' | 'VALUE';

/** A type-checked expression (IR `IRExpr`, design §4.7). */
export type IRExpr = {
  /** Canonical print of `ast`. */
  readonly src: string;
  readonly ast: ExprNode;
  readonly type: ExprType;
  /** Referenced paths (lambda parameters excluded), sorted. */
  readonly refs: readonly string[];
  /** Referenced context-fact fields as `fact.field`, sorted. */
  readonly contextRefs: readonly string[];
};

export type CompileExpressionResult = {
  readonly expr?: IRExpr;
  readonly diagnostics: readonly ExprDiagnostic[];
};

class Checker {
  readonly diagnostics: ExprDiagnostic[] = [];
  readonly refs = new Set<string>();
  readonly contextRefs = new Set<string>();
  readonly #lambdas: { name: string; type: ExprType }[] = [];

  constructor(
    readonly spans: SpanTable,
    readonly scope: TypeScope,
    readonly srcLength: number,
  ) {}

  report(code: ExprDiagnostic['code'], node: ExprNode, params: ExprDiagnostic['params'] = {}) {
    const span = this.spans.get(node) ?? { start: 0, end: this.srcLength };
    this.diagnostics.push({ code, params, start: span.start, end: span.end });
  }

  mismatch(node: ExprNode, expected: string, actual: ExprType | string): ExprType {
    const shown = typeof actual === 'string' ? actual : displayType(actual);
    this.report('TYPE_MISMATCH', node, { expected, actual: shown });
    return ANY;
  }

  check(node: ExprNode): ExprType {
    if (node.k === 'lit') {
      if (node.t === 'boolean') return BOOLEAN;
      return node.t === 'string' ? STRING : node.t === 'integer' ? INTEGER : DECIMAL;
    }
    if (node.k === 'path') return this.#path(node);
    if (node.k === 'not') return this.#logical([node.e]);
    if (node.k === 'and' || node.k === 'or') return this.#logical(node.es);
    if (node.k === 'neg') {
      const type = this.check(node.e);
      if (type.kind === 'any' || isNumeric(type) || type.kind === 'duration') return type;
      return this.mismatch(node.e, 'a number or duration', type);
    }
    if (node.k === 'cmp') {
      const left = this.check(node.l);
      const right = this.check(node.r);
      const ok =
        node.op === '==' || node.op === '!='
          ? this.#comparable(node.l, left, node.r, right)
          : this.#ordered(node, left, right);
      return ok ? tri(left.nullable || right.nullable) : TRIBOOL;
    }
    if (node.k === 'in') return this.#membership(node.l, node.r);
    if (node.k === 'isnull') {
      this.check(node.e);
      return BOOLEAN;
    }
    if (node.k === 'matches') {
      const type = this.check(node.e);
      if (type.kind !== 'any' && type.kind !== 'string' && type.kind !== 'enum') {
        this.mismatch(node.e, 'string', type);
      }
      const compiled = compileRegex(node.pattern);
      if (!compiled.ok) this.report('REGEX_INVALID', node, { detail: compiled.error.detail });
      return tri(type.nullable);
    }
    if (node.k === 'arith') return this.#arithmetic(node);
    if (node.k === 'list') return this.#list(node);
    if (node.k === 'call') return this.#call(node);
    this.report('EXPR_SYNTAX_ERROR', node, { detail: 'a lambda is not a value' });
    return ANY;
  }

  #path(node: Extract<ExprNode, { k: 'path' }>): ExprType {
    const lambda = this.#lambdas.findLast((entry) => entry.name === node.root);
    const root = this.scope.roots.get(node.root);
    let kind: RootKind;
    let type: ExprType;
    if (lambda !== undefined) {
      kind = 'lambda';
      type = lambda.type;
    } else if (root !== undefined) {
      kind = root.kind;
      type = root.type;
    } else {
      const names = [...this.scope.roots.keys(), ...this.#lambdas.map((entry) => entry.name)];
      const suggestion = nearestName(node.root, names);
      this.report('EXPR_UNKNOWN_IDENTIFIER', node, {
        name: node.root,
        ...(suggestion === undefined ? {} : { suggestion }),
      });
      return ANY;
    }
    let text = node.root;
    let nullable = type.nullable;
    for (const seg of node.segs) {
      if (kind === 'fact' && text === node.root)
        this.contextRefs.add(`${node.root}.${String(seg)}`);
      text += typeof seg === 'number' ? `[${String(seg)}]` : `.${seg}`;
      if (type.kind === 'any') {
        type = ANY;
        continue;
      }
      if (typeof seg === 'number') {
        if (type.kind !== 'array') {
          this.#record(kind, node, text);
          return this.mismatch(node, 'an array', type);
        }
        type = type.of ?? ANY;
        nullable = true;
      } else {
        const field = type.kind === 'object' ? type.fields?.[seg] : undefined;
        if (type.kind !== 'object') {
          this.#record(kind, node, text);
          return this.mismatch(node, 'an object', type);
        }
        if (field === undefined) {
          this.#record(kind, node, text);
          if (kind === 'fact') {
            this.report('UNDECLARED_CONTEXT_FACT', node, { path: text });
          } else {
            const suggestion = nearestName(seg, Object.keys(type.fields ?? {}));
            this.report('EXPR_UNKNOWN_IDENTIFIER', node, {
              name: text,
              ...(suggestion === undefined ? {} : { suggestion }),
            });
          }
          return ANY;
        }
        type = field;
      }
      nullable ||= type.nullable;
    }
    if (kind === 'fact' && node.segs.length === 0) this.contextRefs.add(node.root);
    this.#record(kind, node, text);
    return withNullable(type, nullable || type.kind === 'any');
  }

  #record(kind: RootKind, node: Extract<ExprNode, { k: 'path' }>, text: string) {
    if (kind !== 'lambda') this.refs.add(text === node.root ? text : printExpression(node));
  }

  #logical(operands: readonly ExprNode[]): ExprType {
    let unknown = false;
    for (const operand of operands) {
      const type = this.check(operand);
      if (type.kind !== 'boolean' && type.kind !== 'tribool' && type.kind !== 'any') {
        this.mismatch(operand, 'boolean', type);
      }
      unknown ||= isTri(type) || type.kind === 'any';
    }
    return tri(unknown);
  }

  #comparable(lNode: ExprNode, left: ExprType, rNode: ExprNode, right: ExprType): boolean {
    if (left.kind === 'any' || right.kind === 'any') return true;
    if (left.kind === 'enum' && (right.kind === 'string' || right.kind === 'enum')) {
      return this.#enumLiteral(left, rNode);
    }
    if (right.kind === 'enum' && left.kind === 'string') return this.#enumLiteral(right, lNode);
    if (left.kind === 'array' || left.kind === 'object') {
      this.mismatch(lNode, 'a comparable value', left);
      return false;
    }
    if (isNumeric(left) && isNumeric(right)) return true;
    const logical = (type: ExprType) => type.kind === 'boolean' || type.kind === 'tribool';
    if (left.kind === right.kind || (logical(left) && logical(right))) return true;
    this.mismatch(rNode, displayType(withNullable(left, false)), right);
    return false;
  }

  #enumLiteral(type: ExprType, node: ExprNode): boolean {
    if (node.k !== 'lit' || node.t !== 'string') return true;
    const values = type.values ?? [];
    if (values.includes(node.v)) return true;
    this.report('ENUM_LITERAL_INVALID', node, { value: node.v, allowed: values.join(', ') });
    return false;
  }

  #ordered(node: Extract<ExprNode, { k: 'cmp' }>, left: ExprType, right: ExprType): boolean {
    if (left.kind === 'any' || right.kind === 'any') return true;
    if (isNumeric(left) && isNumeric(right)) return true;
    const orderable = ['datetime', 'duration', 'string'];
    if (left.kind === right.kind && orderable.includes(left.kind)) return true;
    const target = orderable.includes(left.kind) || isNumeric(left) ? node.r : node.l;
    const actual = target === node.r ? right : left;
    this.mismatch(target, 'a number, string, datetime or duration of the same kind', actual);
    return false;
  }

  #membership(lNode: ExprNode, rNode: ExprNode): ExprType {
    const left = this.check(lNode);
    const right = this.check(rNode);
    if (right.kind === 'any') return TRIBOOL;
    if (right.kind !== 'array') return (this.mismatch(rNode, 'an array', right), TRIBOOL);
    const element = right.of ?? ANY;
    let ok: boolean;
    if (rNode.k === 'list' && left.kind === 'enum') {
      ok = rNode.items.every((item) => this.#enumLiteral(left, item));
    } else {
      ok = this.#comparable(lNode, left, rNode, element);
    }
    return ok ? tri(left.nullable || right.nullable || element.nullable) : TRIBOOL;
  }

  #arithmetic(node: Extract<ExprNode, { k: 'arith' }>): ExprType {
    const left = this.check(node.l);
    const right = this.check(node.r);
    const nullable = left.nullable || right.nullable;
    if (left.kind === 'any' || right.kind === 'any') return ANY;
    const result = arithmeticType(node.op, left, right);
    if (result === undefined) {
      this.report('TYPE_MISMATCH', node, {
        expected: `operands that support "${node.op}"`,
        actual: `${displayType(left)} ${node.op} ${displayType(right)}`,
      });
      return ANY;
    }
    if ((node.op === '/' || node.op === '%') && isZeroLiteral(node.r)) {
      this.report('POSSIBLE_DIVISION_BY_ZERO', node.r);
    }
    return withNullable(result, nullable);
  }

  #list(node: Extract<ExprNode, { k: 'list' }>): ExprType {
    let element: ExprType | undefined;
    for (const item of node.items) {
      const type = this.check(item);
      if (element === undefined) {
        element = type;
        continue;
      }
      const unified = unify(element, type);
      if (unified === undefined) {
        this.mismatch(item, displayType(element), type);
        element = ANY;
      } else {
        element = unified;
      }
    }
    return arrayOf(element ?? ANY);
  }

  #arity(node: Extract<ExprNode, { k: 'call' }>, min: number, max = min): boolean {
    if (node.args.length >= min && node.args.length <= max) return true;
    const expected =
      min === max ? `${String(min)} argument(s)` : `${String(min)}-${String(max)} arguments`;
    this.report('TYPE_MISMATCH', node, {
      expected: `${node.fn}() with ${expected}`,
      actual: `${String(node.args.length)} argument(s)`,
    });
    for (const arg of node.args) if (arg.k !== 'lambda') this.check(arg);
    return false;
  }

  #arg(node: ExprNode, accepts: (type: ExprType) => boolean, expected: string): ExprType {
    const type = this.check(node);
    if (type.kind === 'any' || accepts(type)) return type;
    this.mismatch(node, expected, type);
    return ANY;
  }

  #call(node: Extract<ExprNode, { k: 'call' }>): ExprType {
    const { fn, args } = node;
    const [first, second] = args;
    const isString = (type: ExprType) => type.kind === 'string' || type.kind === 'enum';
    if (fn === 'any' || fn === 'all' || fn === 'none' || fn === 'countIf') {
      if (!this.#arity(node, 2) || first === undefined || second === undefined) return ANY;
      const list = this.#arg(first, (type) => type.kind === 'array', 'an array');
      if (second.k !== 'lambda') {
        this.check(second);
        this.report('TYPE_MISMATCH', second, {
          expected: 'a lambda (x -> condition)',
          actual: 'a value',
        });
        return ANY;
      }
      this.#lambda(second, list.kind === 'array' ? (list.of ?? ANY) : ANY);
      return fn === 'countIf' ? withNullable(INTEGER, true) : TRIBOOL;
    }
    if (fn === 'present') {
      if (!this.#arity(node, 1) || first === undefined) return BOOLEAN;
      if (first.k !== 'path') {
        this.check(first);
        this.report('TYPE_MISMATCH', first, { expected: 'a path', actual: 'an expression' });
      } else {
        this.check(first);
      }
      return BOOLEAN;
    }
    if (fn === 'coalesce') {
      if (!this.#arity(node, 2) || first === undefined || second === undefined) return ANY;
      const before = new Set(this.contextRefs);
      const a = this.check(first);
      const fact = [...this.contextRefs].find((ref) => !before.has(ref));
      if (fact !== undefined || (first.k === 'path' && this.#isFactRoot(first.root))) {
        this.report('UNSAFE_UNKNOWN_COERCION', node, { path: fact ?? printExpression(first) });
      }
      const b = this.check(second);
      const unified = unify(a, b);
      if (unified === undefined)
        return this.mismatch(second, displayType(withNullable(a, false)), b);
      return withNullable(unified, b.nullable);
    }
    if (fn === 'size' || fn === 'count') {
      if (!this.#arity(node, 1) || first === undefined) return withNullable(INTEGER, true);
      const accepts =
        fn === 'size'
          ? (type: ExprType) => isString(type) || type.kind === 'array'
          : (type: ExprType) => type.kind === 'array';
      const type = this.#arg(first, accepts, fn === 'size' ? 'a string or array' : 'an array');
      return withNullable(INTEGER, type.nullable);
    }
    if (fn === 'contains' || fn === 'startsWith' || fn === 'endsWith') {
      if (!this.#arity(node, 2) || first === undefined || second === undefined) return TRIBOOL;
      const a = this.#arg(first, isString, 'string');
      const b = this.#arg(second, isString, 'string');
      return tri(a.nullable || b.nullable);
    }
    if (fn === 'lower' || fn === 'upper' || fn === 'trim') {
      if (!this.#arity(node, 1) || first === undefined) return ANY;
      const type = this.#arg(first, isString, 'string');
      return withNullable(STRING, type.nullable);
    }
    if (fn === 'sum' || fn === 'min' || fn === 'max') {
      if (!this.#arity(node, 1) || first === undefined) return ANY;
      const allowed =
        fn === 'sum'
          ? ['integer', 'decimal', 'duration']
          : ['integer', 'decimal', 'duration', 'datetime', 'string'];
      const list = this.#arg(
        first,
        (type) =>
          type.kind === 'array' &&
          (type.of === undefined || type.of.kind === 'any' || allowed.includes(type.of.kind)),
        `an array of ${allowed.join(', ')}`,
      );
      const element = list.kind === 'array' ? (list.of ?? ANY) : ANY;
      return withNullable(element, true);
    }
    if (fn === 'abs' || fn === 'floor' || fn === 'ceil' || fn === 'round') {
      if (!this.#arity(node, 1, fn === 'round' ? 2 : 1) || first === undefined) return ANY;
      const type = this.#arg(first, isNumeric, 'a number');
      if (second !== undefined) this.#scale(second);
      return type;
    }
    if (fn === 'decimal' || fn === 'datetime' || fn === 'duration') {
      if (!this.#arity(node, 1) || first === undefined) return ANY;
      const type = this.#arg(first, (t) => t.kind === 'string', 'string');
      if (first.k === 'lit' && first.t === 'string' && !literalParses(fn, first.v)) {
        this.report('TYPE_MISMATCH', first, {
          expected: `a valid ${fn} literal`,
          actual: `'${first.v}'`,
        });
      }
      const result = fn === 'decimal' ? DECIMAL : fn === 'datetime' ? DATETIME : DURATION;
      return withNullable(result, type.nullable);
    }
    if (fn === 'daysBetween') {
      if (!this.#arity(node, 2) || first === undefined || second === undefined) return ANY;
      const a = this.#arg(first, (t) => t.kind === 'datetime', 'datetime');
      const b = this.#arg(second, (t) => t.kind === 'datetime', 'datetime');
      return withNullable(INTEGER, a.nullable || b.nullable);
    }
    this.report('EXPR_UNKNOWN_FUNCTION', node, { name: fn });
    return ANY;
  }

  #scale(node: ExprNode) {
    const ok = node.k === 'lit' && node.t === 'integer' && Number(node.v) <= 10;
    if (!ok) {
      this.check(node);
      this.report('TYPE_MISMATCH', node, {
        expected: 'an integer literal 0..10',
        actual: printExpression(node),
      });
    }
  }

  #isFactRoot(name: string): boolean {
    return (
      this.scope.roots.get(name)?.kind === 'fact' &&
      !this.#lambdas.some((entry) => entry.name === name)
    );
  }

  #lambda(node: Extract<ExprNode, { k: 'lambda' }>, element: ExprType) {
    if (
      this.scope.roots.has(node.param) ||
      this.#lambdas.some((entry) => entry.name === node.param)
    ) {
      this.report('DUPLICATE_IDENTIFIER', node, { id: node.param, namespace: 'expression names' });
    }
    this.#lambdas.push({ name: node.param, type: element });
    const body = this.check(node.body);
    this.#lambdas.pop();
    if (body.kind !== 'boolean' && body.kind !== 'tribool' && body.kind !== 'any') {
      this.mismatch(node.body, 'boolean', body);
    }
  }
}

function tri(unknown: boolean): ExprType {
  return unknown ? TRIBOOL : BOOLEAN;
}

function isZeroLiteral(node: ExprNode): boolean {
  return (
    node.k === 'lit' &&
    (node.t === 'integer' || node.t === 'decimal') &&
    /^0(?:\.0*)?$/.test(node.v)
  );
}

function literalParses(fn: 'decimal' | 'datetime' | 'duration', text: string): boolean {
  if (fn === 'decimal') return parseDecimal(text) !== null;
  return (fn === 'datetime' ? parseDatetime(text) : parseDuration(text)) !== null;
}

/** Result type of an arithmetic operator (design §4.4.4), or undefined when not allowed. */
function arithmeticType(op: string, left: ExprType, right: ExprType): ExprType | undefined {
  const numeric = isNumeric(left) && isNumeric(right);
  const integers = left.kind === 'integer' && right.kind === 'integer';
  if (op === '%') return integers ? INTEGER : undefined;
  if (op === '/') return numeric ? DECIMAL : undefined;
  if (numeric) return integers ? INTEGER : DECIMAL;
  const kinds = `${left.kind} ${right.kind}`;
  if (op === '*') {
    return kinds === 'duration integer' || kinds === 'integer duration' ? DURATION : undefined;
  }
  if (kinds === 'duration duration') return DURATION;
  if (kinds === 'datetime duration') return DATETIME;
  if (op === '+' && kinds === 'duration datetime') return DATETIME;
  if (op === '-' && kinds === 'datetime datetime') return DURATION;
  return undefined;
}

/** The common type of list items or coalesce operands. */
function unify(a: ExprType, b: ExprType): ExprType | undefined {
  const nullable = a.nullable || b.nullable;
  if (a.kind === 'any') return withNullable(b, true);
  if (b.kind === 'any') return withNullable(a, true);
  if (isNumeric(a) && isNumeric(b)) {
    return withNullable(a.kind === b.kind ? a : DECIMAL, nullable);
  }
  if (a.kind === 'enum' && b.kind === 'enum') {
    const values = [...new Set([...(a.values ?? []), ...(b.values ?? [])])];
    return { kind: 'enum', nullable, values };
  }
  const stringish = (type: ExprType) => type.kind === 'string' || type.kind === 'enum';
  if (stringish(a) && stringish(b)) return withNullable(STRING, nullable);
  const logical = (type: ExprType) => type.kind === 'boolean' || type.kind === 'tribool';
  if (logical(a) && logical(b)) {
    return a.kind === 'tribool' || b.kind === 'tribool' ? TRIBOOL : withNullable(BOOLEAN, nullable);
  }
  if (a.kind === 'array' && b.kind === 'array') {
    const of = unify(a.of ?? ANY, b.of ?? ANY);
    return of === undefined ? undefined : arrayOf(of, nullable);
  }
  if (a.kind === b.kind && a.kind !== 'object') return withNullable(a, nullable);
  return undefined;
}

/**
 * Parses and type-checks an expression against `scope` (T06-013). The result carries the IR
 * form when there are no ERROR diagnostics; warnings are returned alongside it.
 */
export function compileExpression(
  src: string,
  scope: TypeScope,
  position: ExprPosition,
): CompileExpressionResult {
  const parsed = parseExpression(src);
  if (parsed.ast === undefined) return { diagnostics: parsed.diagnostics };
  const checker = new Checker(parsed.spans, scope, src.length);
  const type = checker.check(parsed.ast);
  if (
    position === 'GUARD' &&
    type.kind !== 'boolean' &&
    type.kind !== 'tribool' &&
    type.kind !== 'any'
  ) {
    checker.report('EXPR_NOT_BOOLEAN', parsed.ast, { actual: displayType(type) });
  }
  const diagnostics = checker.diagnostics;
  if (diagnostics.some((d) => d.code !== 'POSSIBLE_DIVISION_BY_ZERO')) return { diagnostics };
  return {
    expr: {
      src: printExpression(parsed.ast),
      ast: parsed.ast,
      type: position === 'GUARD' && type.kind === 'any' ? TRIBOOL : type,
      refs: [...checker.refs].sort(),
      contextRefs: [...checker.contextRefs].sort(),
    },
    diagnostics,
  };
}

/** Location of an expression inside a document, for {@link toDiagnostic}. */
export type ExprLocation = {
  readonly pointer: string;
  readonly sourceMap?: RangeResolver;
  readonly nodeId?: string;
  readonly edgeId?: string;
  readonly ruleId?: string;
  readonly obligationId?: string;
};

/** Converts an expression diagnostic into a catalogued one at `location`. */
export function toDiagnostic(diagnostic: ExprDiagnostic, location: ExprLocation): Diagnostic {
  const fixEdits: DiagnosticEdit[] =
    diagnostic.replacement === undefined
      ? []
      : [{ pointer: location.pointer, op: 'replace', value: diagnostic.replacement }];
  return pdlDiagnostic(diagnostic.code, {
    ...location,
    params: diagnostic.params,
    exprRange: { start: diagnostic.start, end: diagnostic.end },
    fixEdits,
  });
}
