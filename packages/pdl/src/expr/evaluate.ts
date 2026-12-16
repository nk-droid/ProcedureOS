import type { ExprNode } from './ast.js';
import { canonicalDecimal, Decimal, decimalInRange, parseDecimal } from './decimal.js';
import { printExpression } from './printer.js';
import { compileRegex } from './regex.js';
import {
  formatDatetime,
  formatDuration,
  MS_PER_DAY,
  parseDatetime,
  parseDuration,
} from './time.js';
import type { ExprType } from './types.js';
import {
  EVAL_LIMITS,
  FALSE_VALUE,
  NULL_VALUE,
  TRUE_VALUE,
  type EvalErrorCode,
  type EvalResult,
  type Tri,
  type TypedValue,
} from './values.js';

/**
 * The reference evaluator (T06-014, design §4.4). Logic is Kleene three-valued: UNKNOWN is a
 * null logical value. Errors inside boolean operands (`and`/`or`/`not` operands and the bodies of
 * any/all/none/countIf) become UNKNOWN and are recorded; resource limits always abort. Nothing is
 * thrown out of {@link evaluate}.
 */

/** What the evaluator needs from an `IRExpr`; `type` decides whether `null` reads as UNKNOWN. */
export type Evaluable = { readonly ast: ExprNode; readonly type?: ExprType };

/** Trusted per-evaluation environment (design §4.6). */
export type EvalEnv = { readonly evaluationTime: string };

const RESOURCE_LIMITS: ReadonlySet<EvalErrorCode> = new Set([
  'STEP_LIMIT',
  'COLLECTION_LIMIT',
  'STRING_LIMIT',
]);

const MIN_INSTANT = -62_167_219_200_000; // 0000-01-01T00:00:00.000Z
const MAX_INSTANT = 253_402_300_799_999; // 9999-12-31T23:59:59.999Z

class EvalFailure extends Error {
  constructor(
    readonly code: EvalErrorCode,
    readonly node: ExprNode,
  ) {
    super(code);
  }
}

type Call = Extract<ExprNode, { k: 'call' }>;
type Numeric = Extract<TypedValue, { t: 'integer' | 'decimal' }>;

const bool = (value: boolean): TypedValue => (value ? TRUE_VALUE : FALSE_VALUE);
const isNumeric = (value: TypedValue): value is Numeric =>
  value.t === 'integer' || value.t === 'decimal';
const isText = (value: TypedValue): value is Extract<TypedValue, { t: 'string' | 'enum' }> =>
  value.t === 'string' || value.t === 'enum';

/** Code-point order (S06-DR-033): UTF-16 order with surrogates moved above the BMP. */
export function compareStrings(a: string, b: string): number {
  const length = Math.min(a.length, b.length);
  const fix = (unit: number) =>
    unit >= 0xd800 ? (unit >= 0xe000 ? unit - 0x800 : unit + 0x2000) : unit;
  for (let index = 0; index < length; index += 1) {
    const x = a.charCodeAt(index);
    const y = b.charCodeAt(index);
    if (x !== y) return fix(x) - fix(y);
  }
  return a.length - b.length;
}

const ASCII_SPACE = new Set([9, 10, 11, 12, 13, 32]);

function asciiCase(text: string, upper: boolean): string {
  let out = '';
  for (const char of text) {
    const code = char.charCodeAt(0);
    if (upper && code >= 97 && code <= 122) out += String.fromCharCode(code - 32);
    else if (!upper && code >= 65 && code <= 90) out += String.fromCharCode(code + 32);
    else out += char;
  }
  return out;
}

function asciiTrim(text: string): string {
  let start = 0;
  let end = text.length;
  while (start < end && ASCII_SPACE.has(text.charCodeAt(start))) start += 1;
  while (end > start && ASCII_SPACE.has(text.charCodeAt(end - 1))) end -= 1;
  return text.slice(start, end);
}

class Evaluator {
  steps = 0;
  readonly errors: EvalErrorCode[] = [];
  readonly #locals: { name: string; value: TypedValue }[] = [];

  constructor(
    readonly bindings: ReadonlyMap<string, TypedValue>,
    readonly evaluationTime: TypedValue,
  ) {}

  fail(code: EvalErrorCode, node: ExprNode): never {
    throw new EvalFailure(code, node);
  }

  compute(node: ExprNode): TypedValue {
    this.#step(node);
    if (node.k === 'lit') {
      if (node.t === 'boolean') return bool(node.v);
      if (node.t === 'integer') return { t: 'integer', v: Number(node.v) };
      return node.t === 'decimal' ? { t: 'decimal', v: node.v } : { t: 'string', v: node.v };
    }
    if (node.k === 'path') return this.#path(node);
    if (node.k === 'not') {
      const value = this.#operand(node.e);
      return value === null ? NULL_VALUE : bool(!value);
    }
    if (node.k === 'and' || node.k === 'or') {
      // Kleene: a definite FALSE (and) or TRUE (or) decides; otherwise any UNKNOWN wins.
      const decisive = node.k === 'or';
      let unknown = false;
      for (const operand of node.es) {
        const value = this.#operand(operand);
        if (value === decisive) return bool(decisive);
        if (value === null) unknown = true;
      }
      return unknown ? NULL_VALUE : bool(!decisive);
    }
    if (node.k === 'cmp') {
      const left = this.compute(node.l);
      const right = this.compute(node.r);
      if (left.t === 'null' || right.t === 'null') return NULL_VALUE;
      if (node.op === '==' || node.op === '!=') {
        return bool(this.#equals(left, right, node) === (node.op === '=='));
      }
      const order = this.#order(left, right, node);
      if (node.op === '<') return bool(order < 0);
      if (node.op === '<=') return bool(order <= 0);
      return bool(node.op === '>' ? order > 0 : order >= 0);
    }
    if (node.k === 'in') {
      const found = this.#membership(node);
      return found === null ? NULL_VALUE : bool(found !== node.neg);
    }
    if (node.k === 'isnull') return bool((this.compute(node.e).t === 'null') !== node.neg);
    if (node.k === 'matches') {
      const value = this.compute(node.e);
      if (value.t === 'null') return NULL_VALUE;
      if (!isText(value)) return this.fail('TYPE_RUNTIME', node);
      const compiled = compileRegex(node.pattern);
      if (!compiled.ok)
        return this.fail(compiled.error.kind === 'limit' ? 'REGEX_LIMIT' : 'PARSE', node);
      return bool(compiled.regex.test(value.v));
    }
    if (node.k === 'arith') return this.#arithmetic(node);
    if (node.k === 'neg') return this.#negate(node);
    if (node.k === 'list') return { t: 'array', v: node.items.map((item) => this.compute(item)) };
    if (node.k === 'call') return this.#call(node);
    return this.fail('TYPE_RUNTIME', node);
  }

  #step(node: ExprNode) {
    this.steps += 1;
    if (this.steps > EVAL_LIMITS.steps) this.fail('STEP_LIMIT', node);
  }

  /** A boolean operand: `null` is UNKNOWN, and non-resource errors become UNKNOWN. */
  #operand(node: ExprNode): boolean | null {
    let value: TypedValue;
    try {
      value = this.compute(node);
    } catch (error) {
      if (!(error instanceof EvalFailure) || RESOURCE_LIMITS.has(error.code)) throw error;
      if (!this.errors.includes(error.code)) this.errors.push(error.code);
      return null;
    }
    if (value.t === 'null') return null;
    if (value.t !== 'boolean') return this.fail('TYPE_RUNTIME', node);
    return value.v;
  }

  #checked(value: TypedValue | undefined, node: ExprNode): TypedValue {
    if (value === undefined) return NULL_VALUE;
    if (value.t === 'array' && value.v.length > EVAL_LIMITS.collectionItems) {
      this.fail('COLLECTION_LIMIT', node);
    }
    if (isText(value) && value.v.length > EVAL_LIMITS.stringChars) this.fail('STRING_LIMIT', node);
    return value;
  }

  #path(node: Extract<ExprNode, { k: 'path' }>): TypedValue {
    const local = this.#locals.findLast((entry) => entry.name === node.root);
    let value: TypedValue | undefined =
      local?.value ??
      (node.root === 'evaluationTime' ? this.evaluationTime : this.bindings.get(node.root));
    if (value === undefined) return this.fail('TYPE_RUNTIME', node);
    value = this.#checked(value, node);
    for (const seg of node.segs) {
      if (value.t === 'null') return NULL_VALUE;
      if (typeof seg === 'number') {
        if (value.t !== 'array') return this.fail('TYPE_RUNTIME', node);
        value = this.#checked(value.v[seg], node);
      } else {
        if (value.t !== 'object') return this.fail('TYPE_RUNTIME', node);
        value = this.#checked(Object.hasOwn(value.v, seg) ? value.v[seg] : undefined, node);
      }
    }
    return value;
  }

  #equals(a: TypedValue, b: TypedValue, node: ExprNode): boolean {
    if (isNumeric(a) && isNumeric(b)) return this.#compareNumbers(a, b) === 0;
    if (isText(a) && isText(b)) return a.v === b.v;
    if (a.t === 'boolean' && b.t === 'boolean') return a.v === b.v;
    if ((a.t === 'datetime' || a.t === 'duration') && a.t === b.t) {
      return this.#millis(a, node) === this.#millis(b, node);
    }
    return this.fail('TYPE_RUNTIME', node);
  }

  #order(a: TypedValue, b: TypedValue, node: ExprNode): number {
    if (isNumeric(a) && isNumeric(b)) return this.#compareNumbers(a, b);
    if (isText(a) && isText(b)) return compareStrings(a.v, b.v);
    if ((a.t === 'datetime' || a.t === 'duration') && a.t === b.t) {
      return Math.sign(this.#millis(a, node) - this.#millis(b, node));
    }
    return this.fail('TYPE_RUNTIME', node);
  }

  #compareNumbers(a: Numeric, b: Numeric): number {
    if (a.t === 'integer' && b.t === 'integer') return Math.sign(a.v - b.v);
    return new Decimal(a.v).comparedTo(b.v);
  }

  #millis(value: TypedValue, node: ExprNode): number {
    const ms =
      value.t === 'datetime'
        ? parseDatetime(value.v)
        : value.t === 'duration'
          ? parseDuration(value.v)
          : null;
    return ms ?? this.fail('TYPE_RUNTIME', node);
  }

  #decimal(value: Numeric): Decimal {
    return new Decimal(value.t === 'integer' ? value.v : value.v);
  }

  #toDecimal(value: Decimal, node: ExprNode): TypedValue {
    if (!value.isFinite() || !decimalInRange(value)) this.fail('INTEGER_OVERFLOW', node);
    return { t: 'decimal', v: canonicalDecimal(value) };
  }

  #integer(value: number, node: ExprNode): TypedValue {
    if (!Number.isSafeInteger(value)) this.fail('INTEGER_OVERFLOW', node);
    return { t: 'integer', v: value + 0 };
  }

  #instant(ms: number, node: ExprNode): TypedValue {
    if (ms < MIN_INSTANT || ms > MAX_INSTANT) this.fail('INTEGER_OVERFLOW', node);
    return { t: 'datetime', v: formatDatetime(ms) };
  }

  #duration(ms: number, node: ExprNode): TypedValue {
    if (!Number.isSafeInteger(ms)) this.fail('INTEGER_OVERFLOW', node);
    return { t: 'duration', v: formatDuration(ms) };
  }

  #membership(node: Extract<ExprNode, { k: 'in' }>): boolean | null {
    const needle = this.compute(node.l);
    const haystack = this.compute(node.r);
    if (needle.t === 'null' || haystack.t === 'null') return null;
    if (haystack.t !== 'array') return this.fail('TYPE_RUNTIME', node);
    let unknown = false;
    for (const element of haystack.v) {
      this.#step(node);
      if (element.t === 'null') unknown = true;
      else if (this.#equals(needle, element, node)) return true;
    }
    return unknown ? null : false;
  }

  #arithmetic(node: Extract<ExprNode, { k: 'arith' }>): TypedValue {
    const left = this.compute(node.l);
    const right = this.compute(node.r);
    if (left.t === 'null' || right.t === 'null') return NULL_VALUE;
    const { op } = node;
    if (isNumeric(left) && isNumeric(right)) {
      if ((op === '/' || op === '%') && this.#compareNumbers(right, { t: 'integer', v: 0 }) === 0) {
        this.fail('DIVISION_BY_ZERO', node);
      }
      if (left.t === 'integer' && right.t === 'integer' && op !== '/') {
        if (op === '+') return this.#integer(left.v + right.v, node);
        if (op === '-') return this.#integer(left.v - right.v, node);
        if (op === '*') return this.#integer(left.v * right.v, node);
        return this.#integer(left.v % right.v, node);
      }
      if (op === '%') return this.fail('TYPE_RUNTIME', node);
      const a = this.#decimal(left);
      const b = this.#decimal(right);
      if (op === '+') return this.#toDecimal(a.plus(b), node);
      if (op === '-') return this.#toDecimal(a.minus(b), node);
      return this.#toDecimal(op === '*' ? a.times(b) : a.div(b), node);
    }
    const kinds = `${left.t} ${right.t}`;
    if (op === '*' && (kinds === 'duration integer' || kinds === 'integer duration')) {
      const [duration, factor] = left.t === 'duration' ? [left, right] : [right, left];
      return this.#duration(this.#millis(duration, node) * Number(factor.v), node);
    }
    if (op === '+' || op === '-') {
      const sign = op === '+' ? 1 : -1;
      if (kinds === 'datetime duration' || (op === '+' && kinds === 'duration datetime')) {
        const [instant, duration] = left.t === 'datetime' ? [left, right] : [right, left];
        return this.#instant(
          this.#millis(instant, node) + sign * this.#millis(duration, node),
          node,
        );
      }
      if (kinds === 'duration duration') {
        return this.#duration(this.#millis(left, node) + sign * this.#millis(right, node), node);
      }
      if (op === '-' && kinds === 'datetime datetime') {
        return this.#duration(this.#millis(left, node) - this.#millis(right, node), node);
      }
    }
    return this.fail('TYPE_RUNTIME', node);
  }

  #negate(node: Extract<ExprNode, { k: 'not' | 'neg' }>): TypedValue {
    const value = this.compute(node.e);
    if (value.t === 'null') return NULL_VALUE;
    if (value.t === 'integer') return this.#integer(-value.v, node);
    if (value.t === 'decimal') return this.#toDecimal(new Decimal(value.v).neg(), node);
    if (value.t === 'duration') return this.#duration(-this.#millis(value, node), node);
    return this.fail('TYPE_RUNTIME', node);
  }

  #arg(node: Call, index: number): TypedValue {
    const arg = node.args[index];
    if (arg === undefined || arg.k === 'lambda') return this.fail('TYPE_RUNTIME', node);
    return this.compute(arg);
  }

  #text(node: Call, index: number): string | null {
    const value = this.#arg(node, index);
    if (value.t === 'null') return null;
    return isText(value) ? value.v : this.fail('TYPE_RUNTIME', node);
  }

  #array(node: Call): readonly TypedValue[] | null {
    const value = this.#arg(node, 0);
    if (value.t === 'null') return null;
    return value.t === 'array' ? value.v : this.fail('TYPE_RUNTIME', node);
  }

  #call(node: Call): TypedValue {
    const { fn } = node;
    if (fn === 'any' || fn === 'all' || fn === 'none' || fn === 'countIf') return this.#fold(node);
    if (fn === 'present') return bool(this.#arg(node, 0).t !== 'null');
    if (fn === 'coalesce') {
      const first = this.#arg(node, 0);
      return first.t === 'null' ? this.#arg(node, 1) : first;
    }
    if (fn === 'size' || fn === 'count') {
      const value = this.#arg(node, 0);
      if (value.t === 'null') return NULL_VALUE;
      if (value.t === 'array') return { t: 'integer', v: value.v.length };
      if (fn === 'size' && isText(value)) return { t: 'integer', v: Array.from(value.v).length };
      return this.fail('TYPE_RUNTIME', node);
    }
    if (fn === 'contains' || fn === 'startsWith' || fn === 'endsWith') {
      const text = this.#text(node, 0);
      const part = this.#text(node, 1);
      if (text === null || part === null) return NULL_VALUE;
      if (fn === 'contains') return bool(text.includes(part));
      return bool(fn === 'startsWith' ? text.startsWith(part) : text.endsWith(part));
    }
    if (fn === 'lower' || fn === 'upper' || fn === 'trim') {
      const text = this.#text(node, 0);
      if (text === null) return NULL_VALUE;
      return { t: 'string', v: fn === 'trim' ? asciiTrim(text) : asciiCase(text, fn === 'upper') };
    }
    if (fn === 'sum' || fn === 'min' || fn === 'max') return this.#aggregate(node, fn);
    if (fn === 'abs' || fn === 'floor' || fn === 'ceil' || fn === 'round') {
      return this.#rounding(node, fn);
    }
    if (fn === 'decimal' || fn === 'datetime' || fn === 'duration') {
      const text = this.#text(node, 0);
      if (text === null) return NULL_VALUE;
      if (fn === 'decimal') {
        const value = parseDecimal(text);
        return value === null ? this.fail('PARSE', node) : this.#toDecimal(value, node);
      }
      const ms = fn === 'datetime' ? parseDatetime(text) : parseDuration(text);
      if (ms === null) return this.fail('PARSE', node);
      return fn === 'datetime' ? this.#instant(ms, node) : this.#duration(ms, node);
    }
    if (fn === 'daysBetween') {
      const from = this.#arg(node, 0);
      const to = this.#arg(node, 1);
      if (from.t === 'null' || to.t === 'null') return NULL_VALUE;
      if (from.t !== 'datetime' || to.t !== 'datetime') return this.fail('TYPE_RUNTIME', node);
      const days = Math.floor((this.#millis(to, node) - this.#millis(from, node)) / MS_PER_DAY);
      return this.#integer(days, node);
    }
    return this.fail('TYPE_RUNTIME', node);
  }

  /** any/all/none/countIf: Kleene folds; `all([])` is TRUE and `any([])` is FALSE. */
  #fold(node: Call): TypedValue {
    const items = this.#array(node);
    const lambda = node.args[1];
    if (lambda?.k !== 'lambda') return this.fail('TYPE_RUNTIME', node);
    if (items === null) return NULL_VALUE;
    let unknown = false;
    let count = 0;
    for (const item of items) {
      this.#locals.push({ name: lambda.param, value: item });
      let value: boolean | null;
      try {
        value = this.#operand(lambda.body);
      } finally {
        this.#locals.pop();
      }
      if (value === null) {
        if (node.fn === 'countIf') return NULL_VALUE;
        unknown = true;
      } else if (value) {
        if (node.fn === 'any') return TRUE_VALUE;
        if (node.fn === 'none') return FALSE_VALUE;
        count += 1;
      } else if (node.fn === 'all') {
        return FALSE_VALUE;
      }
    }
    if (node.fn === 'countIf') return { t: 'integer', v: count };
    if (unknown) return NULL_VALUE;
    return bool(node.fn !== 'any');
  }

  #aggregate(node: Call, fn: 'sum' | 'min' | 'max'): TypedValue {
    const items = this.#array(node);
    if (items === null || items.length === 0) return NULL_VALUE;
    let best: TypedValue | undefined;
    let total: Decimal | null = null;
    let integerTotal = 0;
    let durationTotal = 0;
    for (const item of items) {
      this.#step(node);
      if (item.t === 'null') return NULL_VALUE;
      if (fn !== 'sum') {
        if (best === undefined || this.#order(item, best, node) * (fn === 'min' ? -1 : 1) > 0) {
          best = item;
        }
      } else if (item.t === 'duration') {
        durationTotal += this.#millis(item, node);
        best = item;
      } else if (item.t === 'integer' && total === null) {
        integerTotal += item.v;
        if (!Number.isSafeInteger(integerTotal)) this.fail('INTEGER_OVERFLOW', node);
        best = item;
      } else if (isNumeric(item)) {
        total = (total ?? new Decimal(integerTotal)).plus(this.#decimal(item));
        best = item;
      } else {
        return this.fail('TYPE_RUNTIME', node);
      }
    }
    if (best === undefined) return NULL_VALUE;
    if (fn !== 'sum') return best;
    if (best.t === 'duration') {
      if (items.some((item) => item.t !== 'duration')) return this.fail('TYPE_RUNTIME', node);
      return this.#duration(durationTotal, node);
    }
    if (items.some((item) => item.t === 'duration')) return this.fail('TYPE_RUNTIME', node);
    return total === null ? this.#integer(integerTotal, node) : this.#toDecimal(total, node);
  }

  #rounding(node: Call, fn: 'abs' | 'floor' | 'ceil' | 'round'): TypedValue {
    const value = this.#arg(node, 0);
    let scale = 0;
    if (fn === 'round' && node.args.length > 1) {
      const given = this.#arg(node, 1);
      if (given.t !== 'integer' || given.v < 0 || given.v > 10)
        return this.fail('TYPE_RUNTIME', node);
      scale = given.v;
    }
    if (value.t === 'null') return NULL_VALUE;
    if (value.t === 'integer') return fn === 'abs' ? this.#integer(Math.abs(value.v), node) : value;
    if (value.t !== 'decimal') return this.fail('TYPE_RUNTIME', node);
    const number = new Decimal(value.v);
    if (fn === 'abs') return this.#toDecimal(number.abs(), node);
    if (fn === 'floor') return this.#toDecimal(number.floor(), node);
    if (fn === 'ceil') return this.#toDecimal(number.ceil(), node);
    return this.#toDecimal(number.toDecimalPlaces(scale, Decimal.ROUND_HALF_EVEN), node);
  }
}

const LOGICAL_CALLS = new Set([
  'any',
  'all',
  'none',
  'contains',
  'startsWith',
  'endsWith',
  'present',
]);

function isLogicalForm(node: ExprNode): boolean {
  if (node.k === 'call') return LOGICAL_CALLS.has(node.fn);
  return ['not', 'and', 'or', 'cmp', 'in', 'isnull', 'matches'].includes(node.k);
}

function truthOf(value: TypedValue, expr: Evaluable): Tri | null {
  if (value.t === 'boolean') return value.v ? 'TRUE' : 'FALSE';
  if (value.t !== 'null') return null;
  const kind = expr.type?.kind;
  const logical = kind === 'boolean' || kind === 'tribool' || isLogicalForm(expr.ast);
  return logical ? 'UNKNOWN' : null;
}

/**
 * Evaluates a compiled expression against trusted bindings (design §4.6). Deterministic: the
 * same expression, bindings and environment give the same result, steps and errors.
 */
export function evaluate(
  expr: Evaluable,
  bindings: ReadonlyMap<string, TypedValue>,
  env: EvalEnv,
): EvalResult {
  const now = parseDatetime(env.evaluationTime);
  const evaluator = new Evaluator(
    bindings,
    now === null ? NULL_VALUE : { t: 'datetime', v: formatDatetime(now) },
  );
  try {
    if (now === null) evaluator.fail('TYPE_RUNTIME', expr.ast);
    const value = evaluator.compute(expr.ast);
    return {
      ok: true,
      value,
      tri: truthOf(value, expr),
      steps: evaluator.steps,
      errors: [...evaluator.errors],
    };
  } catch (error) {
    if (!(error instanceof EvalFailure)) throw error;
    return {
      ok: false,
      error: { code: error.code, at: printExpression(error.node) },
      steps: evaluator.steps,
    };
  }
}
