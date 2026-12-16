import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { DiagnosticSchema } from '../../src/common/diagnostic.js';
import { buildTypeScope } from '../../src/expr/scope.js';
import { compileExpression, toDiagnostic } from '../../src/expr/typecheck.js';
import { displayType } from '../../src/expr/types.js';
import { parsePdl } from '../../src/parse/parse-pdl.js';
import { validatePdlSchema } from '../../src/schema/validate.js';
import { SCOPE } from './support.js';

function typeOf(src: string, position: 'GUARD' | 'VALUE' = 'VALUE'): string {
  const result = compileExpression(src, SCOPE, position);
  expect(result.diagnostics).toEqual([]);
  return result.expr === undefined ? 'none' : displayType(result.expr.type);
}

function codes(src: string, position: 'GUARD' | 'VALUE' = 'VALUE'): string[] {
  const result = compileExpression(src, SCOPE, position);
  expect(result.expr).toBeUndefined();
  return result.diagnostics.map((d) => d.code);
}

describe('compileExpression type rules (T06-013, design §4.4.4)', () => {
  it.each([
    ['inputs.count == 1', 'boolean'],
    ['inputs.count == 1.5', 'boolean'],
    ['inputs.maybeCount == 1', 'tribool'],
    ["inputs.kind == 'A'", 'boolean'],
    ["inputs.name < 'b'", 'boolean'],
    ['inputs.when < evaluationTime', 'boolean'],
    ['inputs.flag and inputs.maybeFlag', 'tribool'],
    ['not inputs.flag', 'boolean'],
    ['inputs.maybeName is null', 'boolean'],
    ['inputs.name in inputs.tags', 'boolean'],
    ["inputs.kind not in ['A']", 'boolean'],
    ["inputs.maybeName matches '^a+$'", 'tribool'],
    ['inputs.count + 1', 'integer'],
    ['inputs.count + inputs.amount', 'decimal'],
    ['inputs.count / 2', 'decimal'],
    ['inputs.count % 2', 'integer'],
    ['inputs.maybeCount * 2', 'integer?'],
    ['inputs.when + inputs.wait', 'datetime'],
    ['inputs.when - evaluationTime', 'duration'],
    ['inputs.wait * 2', 'duration'],
    ['-inputs.wait', 'duration'],
    ['inputs.tags[0]', 'string?'],
    ['[1, 2.5]', 'array<decimal>'],
    ['qualityContext.scopeResolved', 'boolean?'],
    ['qualityContext.state', 'enum(known|unknown|stale|conflict)'],
  ])('%s is %s', (src, type) => {
    expect(typeOf(src)).toBe(type);
  });

  it.each([
    ['inputs.tags == inputs.tags', 'TYPE_MISMATCH'],
    ["inputs.count == 'x'", 'TYPE_MISMATCH'],
    ['inputs.flag < true', 'TYPE_MISMATCH'],
    ['inputs.flag and inputs.count', 'TYPE_MISMATCH'],
    ["inputs.kind == 'C'", 'ENUM_LITERAL_INVALID'],
    ["inputs.kind in ['A', 'Z']", 'ENUM_LITERAL_INVALID'],
    ['inputs.count in inputs.count', 'TYPE_MISMATCH'],
    ["inputs.count matches 'a'", 'TYPE_MISMATCH'],
    ["inputs.name matches '(a)\\\\1'", 'REGEX_INVALID'],
    ["inputs.name matches 'a*?'", 'REGEX_INVALID'],
    ['inputs.amount % 2', 'TYPE_MISMATCH'],
    ['inputs.when + inputs.when', 'TYPE_MISMATCH'],
    ['-inputs.name', 'TYPE_MISMATCH'],
    ["[1, 'a']", 'TYPE_MISMATCH'],
    ['inputs.name.length', 'TYPE_MISMATCH'],
    ['inputs.name[0]', 'TYPE_MISMATCH'],
    ['inptus.count', 'EXPR_UNKNOWN_IDENTIFIER'],
    ['inputs.cuont', 'EXPR_UNKNOWN_IDENTIFIER'],
  ])('%s is rejected with %s', (src, code) => {
    expect(codes(src)).toContain(code);
  });

  it('reports an undeclared fact field at the expression range (S06-AC-022)', () => {
    const src = 'inputs.flag and qualityContext.scopeResolvd == true';
    const result = compileExpression(src, SCOPE, 'GUARD');
    expect(result.diagnostics).toEqual([
      {
        code: 'UNDECLARED_CONTEXT_FACT',
        params: { path: 'qualityContext.scopeResolvd' },
        start: 16,
        end: 43,
      },
    ]);
    const [diagnostic] = result.diagnostics;
    if (diagnostic === undefined) throw new Error('missing diagnostic');
    const located = toDiagnostic(diagnostic, { pointer: '/decisionRules/rules/0/when' });
    expect(DiagnosticSchema.parse(located).location.exprRange).toEqual({ start: 16, end: 43 });
    expect(located.message).toContain('qualityContext.scopeResolvd');
  });

  it('turns a null-comparison replacement into a fix edit', () => {
    const [diagnostic] = compileExpression('inputs.maybeName == null', SCOPE, 'GUARD').diagnostics;
    if (diagnostic === undefined) throw new Error('missing diagnostic');
    const located = toDiagnostic(diagnostic, { pointer: '/steps/0/when' });
    expect(located.suggestedFix?.edits).toEqual([
      { pointer: '/steps/0/when', op: 'replace', value: 'inputs.maybeName is null' },
    ]);
  });

  it('requires a logical expression in guard positions (S06-DR-036)', () => {
    expect(codes('inputs.count + 1', 'GUARD')).toEqual(['EXPR_NOT_BOOLEAN']);
    expect(typeOf('qualityContext.scopeResolved == true', 'GUARD')).toBe('tribool');
  });

  it('records refs and context refs, excluding lambda parameters', () => {
    const result = compileExpression(
      "any(qualityContext.sourceFindingIds, id -> id == inputs.name) and qualityContext.state == 'known'",
      SCOPE,
      'GUARD',
    );
    expect(result.expr?.refs).toEqual([
      'inputs.name',
      'qualityContext.sourceFindingIds',
      'qualityContext.state',
    ]);
    expect(result.expr?.contextRefs).toEqual([
      'qualityContext.sourceFindingIds',
      'qualityContext.state',
    ]);
    expect(result.expr?.src).toBe(
      "any(qualityContext.sourceFindingIds, id -> id == inputs.name) and qualityContext.state == 'known'",
    );
  });

  it('rejects a lambda parameter that shadows a root or an outer parameter', () => {
    expect(codes('any(inputs.tags, inputs -> true)')).toEqual(['DUPLICATE_IDENTIFIER']);
    expect(codes('any(inputs.tags, t -> any(inputs.tags, t -> true))')).toEqual([
      'DUPLICATE_IDENTIFIER',
    ]);
    expect(typeOf('any(inputs.tags, t -> t == inputs.name) and any(inputs.tags, t -> true)')).toBe(
      'tribool',
    );
  });

  it('forbids coalescing an unknown context fact (S06-DR-030)', () => {
    expect(codes('coalesce(qualityContext.scopeResolved, false)')).toEqual([
      'UNSAFE_UNKNOWN_COERCION',
    ]);
    expect(typeOf("coalesce(inputs.maybeName, 'x')")).toBe('string');
  });

  it('warns about a literal zero divisor without blocking the IR', () => {
    const result = compileExpression('inputs.amount / 0', SCOPE, 'VALUE');
    expect(result.diagnostics.map((d) => d.code)).toEqual(['POSSIBLE_DIVISION_BY_ZERO']);
    expect(result.expr?.type.kind).toBe('decimal');
  });

  it('accepts every guard of the SRS §8.5 excerpt against its own scope', () => {
    const text = readFileSync(new URL('../fixtures/srs-8-5-excerpt.txt', import.meta.url), 'utf8');
    const parsed = parsePdl(text);
    const validated = validatePdlSchema(parsed.ok ? parsed.value : null, undefined, {
      mode: 'FRAGMENT',
    });
    if (!validated.ok) throw new Error('excerpt did not validate');
    const { document } = validated;
    const scope = buildTypeScope(document);
    const rules = document.decisionRules?.rules ?? [];
    expect(rules.length).toBeGreaterThan(0);
    for (const rule of rules) {
      const result = compileExpression(rule.when, scope, 'GUARD');
      expect(result.diagnostics).toEqual([]);
      expect(result.expr?.type.kind).toBe('tribool');
    }
    expect(scope.roots.get('qualityDecision')?.kind).toBe('decision');
  });
});

describe('builtin signatures (design §4.4.5)', () => {
  it.each([
    ['size(inputs.name)', 'integer'],
    ['size(inputs.tags)', 'integer'],
    ["contains(inputs.name, 'a')", 'boolean'],
    ["startsWith(inputs.maybeName, 'a')", 'tribool'],
    ["endsWith(inputs.name, 'a')", 'boolean'],
    ['lower(inputs.name)', 'string'],
    ['upper(inputs.maybeName)', 'string?'],
    ['trim(inputs.name)', 'string'],
    ['present(inputs.maybeName)', 'boolean'],
    ["coalesce(inputs.maybeName, 'x')", 'string'],
    ['count(inputs.tags)', 'integer'],
    ["any(inputs.tags, t -> t == 'a')", 'tribool'],
    ["all(inputs.tags, t -> t == 'a')", 'tribool'],
    ["none(inputs.tags, t -> t == 'a')", 'tribool'],
    ["countIf(inputs.tags, t -> t == 'a')", 'integer?'],
    ['sum(inputs.amounts)', 'decimal?'],
    ['min(inputs.counts)', 'integer?'],
    ['max(inputs.tags)', 'string?'],
    ['abs(inputs.amount)', 'decimal'],
    ['floor(inputs.amount)', 'decimal'],
    ['ceil(inputs.count)', 'integer'],
    ['round(inputs.amount, 2)', 'decimal'],
    ["decimal('1.50')", 'decimal'],
    ["datetime('2026-01-01T00:00:00Z')", 'datetime'],
    ["duration('P1DT2H')", 'duration'],
    ['daysBetween(inputs.when, evaluationTime)', 'integer'],
  ])('%s is %s', (src, type) => {
    expect(typeOf(src)).toBe(type);
  });

  it.each([
    'size(inputs.amount)',
    'size(inputs.name, 1)',
    'contains(inputs.name, 1)',
    'startsWith(inputs.count, inputs.name)',
    'endsWith(inputs.name)',
    'lower(inputs.count)',
    'upper(inputs.tags)',
    'trim()',
    'present(inputs.count + 1)',
    "coalesce(inputs.maybeCount, 'x')",
    'count(inputs.name)',
    'any(inputs.name, t -> true)',
    'all(inputs.tags, true)',
    'none(inputs.tags, t -> t)',
    'countIf(inputs.tags)',
    'sum(inputs.tags)',
    'min(inputs.count)',
    'max([true])',
    "abs('1')",
    'floor(inputs.wait)',
    'ceil(inputs.flag)',
    'round(inputs.amount, 11)',
    'round(inputs.amount, inputs.count)',
    "decimal('1e3')",
    'decimal(1)',
    "datetime('2026-01-01T00:00:00')",
    "datetime('2026-12-31T23:59:60Z')",
    "duration('P1Y')",
    'daysBetween(inputs.when, inputs.count)',
  ])('%s is a type error', (src) => {
    expect(codes(src)).toContain('TYPE_MISMATCH');
  });
});
