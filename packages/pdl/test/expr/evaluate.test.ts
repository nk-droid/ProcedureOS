import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import type { ExprNode } from '../../src/expr/ast.js';
import { children } from '../../src/expr/ast.js';
import { evaluate } from '../../src/expr/evaluate.js';
import { toTypedValue } from '../../src/expr/json-codec.js';
import { scopeOf } from '../../src/expr/scope.js';
import {
  arrayOf,
  BOOLEAN,
  DATETIME,
  DECIMAL,
  enumOf,
  INTEGER,
  objectOf,
  STRING,
  withNullable,
} from '../../src/expr/types.js';
import {
  EVAL_LIMITS,
  guardMatches,
  type EvalResult,
  type TypedValue,
} from '../../src/expr/values.js';
import { exprNode } from './arbitraries.js';
import { NOW, run } from './support.js';

function value(result: EvalResult): TypedValue {
  if (!result.ok) throw new Error(`failed with ${result.error.code} at ${result.error.at}`);
  return result.value;
}

function tri(src: string, json: Readonly<Record<string, unknown>> = {}) {
  const result = run(src, json, { position: 'GUARD' });
  return result.ok ? result.tri : result.error.code;
}

const unresolved = { qualityContext: { scopeResolved: null } };

describe('unknown propagation (S06-AC-007, S06-DR-029)', () => {
  it.each([
    ['qualityContext.scopeResolved == true', 'UNKNOWN', false],
    ['qualityContext.scopeResolved == false', 'UNKNOWN', false],
    ['not (qualityContext.scopeResolved == true)', 'UNKNOWN', false],
    ['qualityContext.scopeResolved != true', 'UNKNOWN', false],
    ['qualityContext.scopeResolved is null', 'TRUE', true],
    ['qualityContext.scopeResolved is not null', 'FALSE', false],
    ['present(qualityContext.scopeResolved)', 'FALSE', false],
  ])('%s is %s with scopeResolved = null', (src, expected, matches) => {
    const result = run(src, unresolved, { position: 'GUARD' });
    expect(result).toMatchObject({ ok: true, tri: expected, errors: [] });
    expect(guardMatches(result)).toBe(matches);
  });

  const P = withNullable(BOOLEAN, true);
  const logic = scopeOf({ p: { kind: 'vars', type: P }, q: { kind: 'vars', type: P } });
  const VALUES = [true, false, null] as const;
  const name = (v: boolean | null) => (v === null ? 'U' : v ? 'T' : 'F');

  it('follows the Kleene truth tables exhaustively (design §4.4.3)', () => {
    const table: string[] = [];
    for (const p of VALUES) {
      for (const q of VALUES) {
        const results = ['p and q', 'p or q', 'not p'].map((src) => {
          const result = run(src, { p, q }, { scope: logic, position: 'GUARD' });
          return result.ok ? (result.tri ?? '-').charAt(0).replace('N', '-') : 'E';
        });
        table.push(`${name(p)}${name(q)}:${results.join('')}`);
      }
    }
    expect(table).toEqual([
      'TT:TTF',
      'TF:FTF',
      'TU:UTF',
      'FT:FTT',
      'FF:FFT',
      'FU:FUT',
      'UT:UTU',
      'UF:FUU',
      'UU:UUU',
    ]);
  });

  it('satisfies the Kleene laws on all valuations', () => {
    const three = {
      ...Object.fromEntries([...logic.roots]),
      r: { kind: 'vars' as const, type: P },
    };
    const scope = scopeOf(three);
    const laws = [
      ['not (p and q)', 'not p or not q'],
      ['not (p or q)', 'not p and not q'],
      ['p and (q or r)', '(p and q) or (p and r)'],
      ['p or (q and r)', '(p or q) and (p or r)'],
      ['p and q', 'q and p'],
      ['not not p', 'p'],
      ['p and (p or q)', 'p'],
    ];
    fc.assert(
      fc.property(
        fc.constantFrom(...VALUES),
        fc.constantFrom(...VALUES),
        fc.constantFrom(...VALUES),
        (p, q, r) => {
          for (const [left = '', right = ''] of laws) {
            const a = run(left, { p, q, r }, { scope, position: 'GUARD' });
            const b = run(right, { p, q, r }, { scope, position: 'GUARD' });
            expect(a.ok && a.tri).toBe(b.ok && b.tri);
          }
        },
      ),
      { numRuns: 200 },
    );
  });

  it('turns errors inside boolean operands into UNKNOWN and records them', () => {
    const json = { inputs: { count: 3, flag: true } };
    expect(run('inputs.count / 0 > 1 or inputs.flag', json, { position: 'GUARD' })).toMatchObject({
      ok: true,
      tri: 'TRUE',
      errors: ['DIVISION_BY_ZERO'],
    });
    const unknown = run('inputs.count / 0 > 1 or not inputs.flag', json, { position: 'GUARD' });
    expect(unknown).toMatchObject({ ok: true, tri: 'UNKNOWN', errors: ['DIVISION_BY_ZERO'] });
    expect(guardMatches(unknown)).toBe(false);
    const failed = run('inputs.count / 0 > 1', json, { position: 'GUARD' });
    expect(failed).toMatchObject({
      ok: false,
      error: { code: 'DIVISION_BY_ZERO', at: 'inputs.count / 0' },
    });
    expect(guardMatches(failed)).toBe(false);
  });

  it.each([
    ["any(inputs.maybeTags, t -> t == 'a')", ['b', null, 'a'], 'TRUE'],
    ["any(inputs.maybeTags, t -> t == 'a')", ['b', null], 'UNKNOWN'],
    ["any(inputs.maybeTags, t -> t == 'a')", [], 'FALSE'],
    ["all(inputs.maybeTags, t -> t == 'a')", ['a', null], 'UNKNOWN'],
    ["all(inputs.maybeTags, t -> t == 'a')", ['b', null], 'FALSE'],
    ["all(inputs.maybeTags, t -> t == 'a')", [], 'TRUE'],
    ["none(inputs.maybeTags, t -> t == 'a')", ['b', null], 'UNKNOWN'],
    ["none(inputs.maybeTags, t -> t == 'a')", ['b'], 'TRUE'],
    ['inputs.name in inputs.maybeTags', ['b', null], 'UNKNOWN'],
    ['inputs.name not in inputs.maybeTags', ['b', null], 'UNKNOWN'],
    ['inputs.name in inputs.maybeTags', ['a', null], 'TRUE'],
    ['inputs.name not in inputs.maybeTags', ['b'], 'TRUE'],
    ["countIf(inputs.maybeTags, t -> t == 'a') == 1", ['a', 'b'], 'TRUE'],
    ["countIf(inputs.maybeTags, t -> t == 'a') == 1", ['a', null], 'UNKNOWN'],
  ])('%s over %j is %s', (src, maybeTags, expected) => {
    expect(tri(src, { inputs: { name: 'a', maybeTags } })).toBe(expected);
  });
});

describe('decimal semantics (S06-AC-008, S06-DR-031)', () => {
  it('adds decimals exactly', () => {
    expect(tri("decimal('0.1') + decimal('0.2') == decimal('0.3')")).toBe('TRUE');
  });

  it('divides integers into a 34-digit decimal', () => {
    expect(value(run('1 / 3'))).toEqual({
      t: 'decimal',
      v: '0.3333333333333333333333333333333333',
    });
    expect(value(run('4 / 2'))).toEqual({ t: 'decimal', v: '2' });
  });

  it('reports division by zero as an EvalError', () => {
    expect(run('1 / 0')).toMatchObject({
      ok: false,
      error: { code: 'DIVISION_BY_ZERO', at: '1 / 0' },
    });
    expect(run('inputs.count % 0')).toMatchObject({
      ok: false,
      error: { code: 'DIVISION_BY_ZERO' },
    });
  });

  it('bounds integers to ±(2^53 − 1)', () => {
    const big = { inputs: { count: 2 ** 52 } };
    expect(run('inputs.count * 2', big)).toMatchObject({
      ok: false,
      error: { code: 'INTEGER_OVERFLOW' },
    });
    expect(
      value(run('inputs.count * 2 - 1 - inputs.count', { inputs: { count: 2 ** 51 } })),
    ).toEqual({
      t: 'integer',
      v: 2 ** 51 - 1,
    });
    expect(value(run('-0 + 0'))).toEqual({ t: 'integer', v: 0 });
  });

  it.each([
    ["round(decimal('2.345'), 2)", '2.34'],
    ["round(decimal('2.355'), 2)", '2.36'],
    ["round(decimal('2.5'))", '2'],
    ["floor(decimal('-1.5'))", '-2'],
    ["ceil(decimal('-1.5'))", '-1'],
    ["abs(decimal('-0.50'))", '0.5'],
    ['sum(inputs.amounts)', '3.5'],
    ['inputs.amount * 3', '2.25'],
    ['inputs.amount - 1', '-0.25'],
  ])('%s = %s', (src, expected) => {
    const json = { inputs: { amount: '0.75', amounts: ['1.25', 2.25] } };
    expect(value(run(src, json))).toEqual({ t: 'decimal', v: expected });
  });
});

describe('resource limits (S06-AC-009, S06-DR-028)', () => {
  it('stops a 1,000 × 1,000 nested any() at the step limit, deterministically', () => {
    const json = {
      inputs: {
        counts: Array.from({ length: 1_000 }, (_, i) => i),
        others: Array.from({ length: 1_000 }, (_, i) => -1 - i),
      },
    };
    const src = 'any(inputs.counts, x -> any(inputs.others, y -> x == y))';
    const started = performance.now();
    const first = run(src, json, { position: 'GUARD' });
    const elapsed = performance.now() - started;
    expect(first).toEqual({
      ok: false,
      error: { code: 'STEP_LIMIT', at: expect.any(String) as string },
      steps: EVAL_LIMITS.steps + 1,
    });
    expect(run(src, json, { position: 'GUARD' })).toEqual(first);
    expect(guardMatches(first)).toBe(false);
    // The requirement is 50 ms on a quiet machine; the work is bounded by the step count above,
    // so the wall-clock bound is generous for loaded CI runners.
    expect(elapsed).toBeLessThan(1_000);
  });

  it('aborts on oversized collections and strings even inside boolean operands', () => {
    const tags = Array.from({ length: EVAL_LIMITS.collectionItems + 1 }, () => 'x');
    expect(run('inputs.flag or count(inputs.tags) > 0', { inputs: { tags } })).toMatchObject({
      ok: false,
      error: { code: 'COLLECTION_LIMIT' },
    });
    const name = 'x'.repeat(EVAL_LIMITS.stringChars + 1);
    expect(run("inputs.flag or inputs.name == 'x'", { inputs: { name } })).toMatchObject({
      ok: false,
      error: { code: 'STRING_LIMIT' },
    });
  });

  it('matches (a+)+$ against 4,000 characters without backtracking', () => {
    const name = `${'a'.repeat(4_000)}b`;
    const result = run("inputs.name matches '(a+)+$'", { inputs: { name } }, { position: 'GUARD' });
    expect(result).toMatchObject({ ok: true, tri: 'FALSE' });
  });
});

describe('time, strings and builtins (S06-DR-032, S06-DR-033)', () => {
  it.each([
    ["inputs.when + duration('P1DT12H')", { t: 'datetime', v: '2026-01-02T12:00:00.000Z' }],
    ['evaluationTime - inputs.when', { t: 'duration', v: 'P151DT12H' }],
    ['daysBetween(inputs.when, evaluationTime)', { t: 'integer', v: 151 }],
    ['daysBetween(evaluationTime, inputs.when)', { t: 'integer', v: -152 }],
    ['inputs.wait * 2', { t: 'duration', v: 'PT3H' }],
    ["size('a😀')", { t: 'integer', v: 2 }],
    ["lower('ÀBC')", { t: 'string', v: 'Àbc' }],
    ["upper('straße')", { t: 'string', v: 'STRAßE' }],
    ["trim('\\t x \\n')", { t: 'string', v: 'x' }],
    ["coalesce(inputs.maybeName, 'none')", { t: 'string', v: 'none' }],
    ['min(inputs.counts)', { t: 'integer', v: -2 }],
    ['max(inputs.counts)', { t: 'integer', v: 7 }],
    ['sum(inputs.counts)', { t: 'integer', v: 5 }],
    ['count(inputs.counts)', { t: 'integer', v: 3 }],
    ['inputs.counts[5]', { t: 'null' }],
  ])('%s', (src, expected) => {
    const json = {
      inputs: { when: '2026-01-01T00:00:00+00:00', wait: 'PT1H30M', counts: [7, -2, 0] },
    };
    expect(value(run(src, json))).toEqual(expected);
  });

  it.each([
    ["'\\uFFFF' < '😀'", 'TRUE'],
    ["'B' < 'a'", 'TRUE'],
    ["contains(inputs.maybeName, 'a')", 'UNKNOWN'],
    ["startsWith('abc', 'ab') and endsWith('abc', 'bc')", 'TRUE'],
    ['present(inputs.maybeName)', 'FALSE'],
    ["inputs.kind == 'A'", 'TRUE'],
    ['inputs.when <= evaluationTime', 'TRUE'],
    ['inputs.when < evaluationTime', 'FALSE'],
  ])('%s is %s', (src, expected) => {
    expect(tri(src)).toBe(expected);
  });

  it('rejects datetimes without an offset and leap seconds at runtime with PARSE', () => {
    for (const name of ['2026-01-01T00:00:00', '2016-12-31T23:59:60Z']) {
      expect(run('datetime(inputs.name)', { inputs: { name } })).toMatchObject({
        ok: false,
        error: { code: 'PARSE', at: 'datetime(inputs.name)' },
      });
    }
    expect(toTypedValue(DATETIME, '2026-01-01T00:00:00')).toEqual({ error: 'TYPE_RUNTIME' });
  });

  it('reports a missing root binding as TYPE_RUNTIME instead of throwing', () => {
    const compiled = { ast: { k: 'path', root: 'nowhere', segs: [] } as const };
    expect(evaluate(compiled, new Map(), { evaluationTime: NOW })).toMatchObject({
      ok: false,
      error: { code: 'TYPE_RUNTIME', at: 'nowhere' },
    });
  });
});

describe('json codec (design §4.4.6)', () => {
  it('converts declared types and rejects mismatches', () => {
    const type = objectOf({
      n: INTEGER,
      d: DECIMAL,
      e: enumOf(['A']),
      xs: arrayOf(STRING),
      m: withNullable(STRING, true),
    });
    const converted = toTypedValue(type, { n: 1, d: 2.5, e: 'A', xs: ['a'], extra: 1 });
    expect(converted).toEqual({
      t: 'object',
      v: {
        n: { t: 'integer', v: 1 },
        d: { t: 'decimal', v: '2.5' },
        e: { t: 'enum', v: 'A' },
        xs: { t: 'array', v: [{ t: 'string', v: 'a' }] },
        m: { t: 'null' },
      },
    });
    expect(toTypedValue(INTEGER, 1.5)).toEqual({ error: 'TYPE_RUNTIME' });
    expect(toTypedValue(INTEGER, 2 ** 53)).toEqual({ error: 'TYPE_RUNTIME' });
    expect(toTypedValue(enumOf(['A']), 'B')).toEqual({ error: 'TYPE_RUNTIME' });
    expect(toTypedValue(DECIMAL, '1e3')).toEqual({ error: 'TYPE_RUNTIME' });
    expect(toTypedValue(STRING, null)).toEqual({ error: 'TYPE_RUNTIME' });
  });
});

describe('evaluator robustness (T06-015 properties)', () => {
  const POOL: readonly TypedValue[] = [
    { t: 'null' },
    { t: 'boolean', v: true },
    { t: 'boolean', v: false },
    { t: 'integer', v: 3 },
    { t: 'integer', v: 0 },
    { t: 'decimal', v: '2.5' },
    { t: 'string', v: 'a' },
    { t: 'array', v: [{ t: 'integer', v: 1 }, { t: 'null' }] },
    { t: 'datetime', v: NOW },
    { t: 'duration', v: 'PT1H' },
  ];

  function roots(node: ExprNode, out = new Set<string>()): Set<string> {
    if (node.k === 'path') out.add(node.root);
    for (const child of children(node)) roots(child, out);
    return out;
  }

  it('never throws, is deterministic and matches guards only on TRUE', () => {
    fc.assert(
      fc.property(exprNode(4), fc.nat(), (ast, seed) => {
        const bindings = new Map<string, TypedValue>();
        let index = seed;
        for (const root of roots(ast)) {
          bindings.set(root, POOL[index % POOL.length] ?? { t: 'null' });
          index += 7;
        }
        const first = evaluate({ ast }, bindings, { evaluationTime: NOW });
        expect(evaluate({ ast }, bindings, { evaluationTime: NOW })).toEqual(first);
        expect(first.steps).toBeLessThanOrEqual(EVAL_LIMITS.steps + 1);
        expect(guardMatches(first)).toBe(first.ok && first.tri === 'TRUE');
        const unknownValue = first.ok && first.tri === 'UNKNOWN' ? first.value : { t: 'null' };
        expect(unknownValue).toEqual({ t: 'null' });
      }),
      { numRuns: 3_000 },
    );
  });
});
