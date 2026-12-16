import { CANONICAL_ENUMS } from '@procedureos/contracts';
import { describe, expect, it } from 'vitest';
import {
  buildDiagnostic,
  compareDiagnostics,
  DIAGNOSTIC_CODE_PATTERN,
  DiagnosticSchema,
  formatMessage,
  sortDiagnostics,
  type Diagnostic,
  type RangeResolver,
  type SourceRange,
} from '../../src/common/diagnostic.js';
import {
  PDL_DIAGNOSTIC_CODES,
  PDL_DIAGNOSTICS,
  pdlDiagnostic,
} from '../../src/common/diagnostic-codes.js';

const range = (start: number, end: number, line = 1): SourceRange => ({
  start: { offset: start, line, column: start + 1 },
  end: { offset: end, line, column: end + 1 },
});

const resolver: RangeResolver = {
  resolveRange: (pointer, part) =>
    pointer === '/steps/0/type' ? (part === 'key' ? range(10, 14) : range(16, 20)) : null,
};

describe('catalogue (S06-AC-019 basis)', () => {
  it('has unique well-formed codes and an English message for each', () => {
    expect(new Set(PDL_DIAGNOSTIC_CODES).size).toBe(PDL_DIAGNOSTIC_CODES.length);
    for (const code of PDL_DIAGNOSTIC_CODES) {
      const definition = PDL_DIAGNOSTICS[code];
      expect(code).toMatch(DIAGNOSTIC_CODE_PATTERN);
      expect(definition.code).toBe(code);
      expect(definition.message.length).toBeGreaterThan(0);
      expect(CANONICAL_ENUMS.DiagnosticSeverity).toContain(definition.severity);
    }
  });

  it('gives every ERROR code a suggested fix and never makes it suppressible', () => {
    const errors = PDL_DIAGNOSTIC_CODES.filter((c) => PDL_DIAGNOSTICS[c].severity === 'ERROR');
    expect(errors.length).toBeGreaterThan(15);
    for (const code of errors) {
      expect(PDL_DIAGNOSTICS[code].fix?.length ?? 0).toBeGreaterThan(0);
      expect(PDL_DIAGNOSTICS[code].suppressible).toBe(false);
    }
  });

  it('builds a schema-valid diagnostic for every code', () => {
    for (const code of PDL_DIAGNOSTIC_CODES) {
      const diagnostic = pdlDiagnostic(code, { pointer: '/steps/0/type', sourceMap: resolver });
      expect(DiagnosticSchema.safeParse(diagnostic).error).toBeUndefined();
    }
  });
});

describe('buildDiagnostic', () => {
  it('fills message key, message, fix, anchor and resolves the value range', () => {
    const d = pdlDiagnostic('INVALID_FIELD_TYPE', {
      pointer: '/steps/0/type',
      params: { expected: 'a string', actual: 'a number' },
      sourceMap: resolver,
      nodeId: 'inspect',
    });
    expect(d).toEqual({
      code: 'INVALID_FIELD_TYPE',
      severity: 'ERROR',
      stage: 'SCHEMA',
      messageKey: 'pos.compiler.INVALID_FIELD_TYPE',
      message: 'Expected a string, found a number.',
      params: { expected: 'a string', actual: 'a number' },
      location: { pointer: '/steps/0/type', range: range(16, 20), nodeId: 'inspect' },
      related: [],
      suggestedFix: { description: 'Change the value to a string.', edits: [] },
      requirementRefs: ['PDL-003'],
      docsAnchor: 'docs/COMPILER.md#invalid_field_type',
      suppressible: false,
    });
  });

  it('resolves key ranges, prefers an explicit range and falls back to null', () => {
    const at = (input: Parameters<typeof pdlDiagnostic>[1]) =>
      pdlDiagnostic('FORBIDDEN_KEY', input).location.range;
    expect(at({ pointer: '/steps/0/type', sourceMap: resolver, part: 'key' })).toEqual(
      range(10, 14),
    );
    expect(at({ pointer: '/steps/0/type', sourceMap: resolver, range: range(1, 2) })).toEqual(
      range(1, 2),
    );
    expect(at({ pointer: '/steps/0/type', range: null, sourceMap: resolver })).toBeNull();
    expect(at({ pointer: '/elsewhere', sourceMap: resolver })).toBeNull();
    expect(at({ pointer: '/steps/0/type' })).toBeNull();
  });

  it('downgrades severity for W/E codes and keeps ERRORs unsuppressible', () => {
    const definition = { ...PDL_DIAGNOSTICS.DEPRECATED_FIELD };
    expect(buildDiagnostic(definition, { pointer: '' }).suppressible).toBe(true);
    expect(buildDiagnostic(definition, { pointer: '', severity: 'ERROR' }).suppressible).toBe(
      false,
    );
    expect(pdlDiagnostic('INVALID_ENUM_VALUE', { pointer: '', severity: 'WARNING' }).severity).toBe(
      'WARNING',
    );
  });

  it('formats messages without evaluating anything and keeps unknown placeholders', () => {
    expect(formatMessage('{a} and {b} and {a}', { a: 1 })).toBe('1 and {b} and 1');
    expect(formatMessage('{constructor}{__proto__}', {})).toBe('{constructor}{__proto__}');
    expect(formatMessage('${a}', { a: 'x' })).toBe('$x');
  });
});

describe('DiagnosticSchema', () => {
  const valid = pdlDiagnostic('FORBIDDEN_KEY', {
    pointer: '/a',
    params: { key: '__proto__' },
    range: range(0, 1),
  });
  const variants: [string, Diagnostic | Record<string, unknown>][] = [
    ['a malformed pointer', { ...valid, location: { ...valid.location, pointer: 'a' } }],
    ['a mismatched message key', { ...valid, messageKey: 'pos.compiler.OTHER' }],
    ['a suppressible ERROR', { ...valid, suppressible: true }],
    ['an unknown field', { ...valid, extra: 1 }],
    ['an empty fix description', { ...valid, suggestedFix: { description: '', edits: [] } }],
    ['an inverted range', { ...valid, location: { ...valid.location, range: range(5, 2) } }],
    [
      'a lowercase code',
      { ...valid, code: 'forbidden_key', messageKey: 'pos.compiler.forbidden_key' },
    ],
    ['an unknown severity', { ...valid, severity: 'FATAL' }],
    ['a non-finite param', { ...valid, params: { n: Number.NaN } }],
  ];

  it('accepts a built diagnostic', () => {
    expect(DiagnosticSchema.parse(valid)).toEqual(valid);
  });

  it.each(variants)('rejects %s', (_name, value) => {
    expect(DiagnosticSchema.safeParse(value).success).toBe(false);
  });
});

describe('ordering (S06-DR-051)', () => {
  const make = (code: 'YAML_WARNING' | 'FORBIDDEN_KEY' | 'ID_STYLE', pointer: string, at = 0) =>
    pdlDiagnostic(code, { pointer, range: range(at, at + 1) });

  it('sorts by severity, pointer, code, related ID and offset regardless of input order', () => {
    const list = [
      make('ID_STYLE', '/a'),
      make('YAML_WARNING', '/b'),
      make('FORBIDDEN_KEY', '/z', 9),
      make('FORBIDDEN_KEY', '/z', 3),
      make('FORBIDDEN_KEY', '/a'),
      pdlDiagnostic('FORBIDDEN_KEY', { pointer: '/a', nodeId: 'b', range: null }),
    ];
    const expected = [list[4], list[5], list[3], list[2], list[1], list[0]];
    expect(sortDiagnostics(list)).toEqual(expected);
    expect(sortDiagnostics([...list].reverse())).toEqual(expected);
    expect(compareDiagnostics(list[0]!, list[0]!)).toBe(0);
  });
});
