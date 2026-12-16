import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import {
  DiagnosticSchema,
  editDistance,
  nearestName,
  parsePdl,
  PDL_DIAGNOSTICS,
  type PdlDiagnosticCode,
  validatePdlSchema,
  type Diagnostic,
} from '../../src/index.js';
import { fullDocument } from './support.js';

const RUNS = Number(process.env['POS_PROPERTY_RUNS'] ?? 300);

function validateYaml(text: string) {
  const parsed = parsePdl(text);
  if (!parsed.ok) throw new Error('fixture does not parse');
  return { parsed, result: validatePdlSchema(parsed.value, parsed.sourceMap) };
}

function summary(diagnostics: readonly Diagnostic[]): string[] {
  return diagnostics.map((d) => `${d.code} ${d.location.pointer}`);
}

function expectWellFormed(diagnostics: readonly Diagnostic[]): void {
  for (const diagnostic of diagnostics) {
    expect(DiagnosticSchema.safeParse(diagnostic).success).toBe(true);
    const template = PDL_DIAGNOSTICS[diagnostic.code as PdlDiagnosticCode].message;
    for (const [, name] of template.matchAll(/\{([A-Za-z]+)\}/g)) {
      expect(diagnostic.params).toHaveProperty([name ?? '']);
    }
    expect(diagnostic.stage === 'SCHEMA' || diagnostic.code === 'INVALID_TRANSITION').toBe(true);
  }
}

const DOCUMENT = `schemaVersion: "1.1"
key: quality.release
releaseVersion: 1.0.0
name: Release
description: Release a batch.
domain: manufacturing
stepz: []
steps:
  - id: start
    type: start
    name: Start
    x-layout: {x: 1, y: 2}
  - id: review
    type: aproval
    name: Review
  - id: done
    type: end
    name: Done
    outcome: success
transitions:
  - {id: e1, from: start, to: review}
  - {id: e2, from: review, to: done, on: APPROVE, when: "true"}
completion:
  requireAllApplicableExecutionGateObligations: true
  exceptionGrantsQualification: false
`;

describe('validatePdlSchema (T06-009, S06-AC-004)', () => {
  it('suggests "steps" for "stepz" with a rename fix at the key', () => {
    const { result } = validateYaml(DOCUMENT);
    const stepz = result.diagnostics.find((d) => d.code === 'UNKNOWN_FIELD');
    expect(stepz?.params).toMatchObject({ field: 'stepz', suggestion: 'steps' });
    expect(stepz?.suggestedFix?.edits).toEqual([
      { pointer: '/stepz', op: 'remove' },
      { pointer: '/steps', op: 'add', value: [] },
    ]);
    expect(stepz?.location.range?.start).toMatchObject({ line: 7, column: 1 });
  });

  it('reports every problem once, sorted, with node and edge IDs', () => {
    const { result } = validateYaml(DOCUMENT);
    expect(result.ok).toBe(false);
    expect(summary(result.diagnostics)).toEqual([
      'INVALID_ENUM_VALUE /steps/1/type',
      'UNKNOWN_FIELD /stepz',
      'INVALID_TRANSITION /transitions/1/when',
    ]);
    expect(result.diagnostics).toHaveLength(3);
    const type = result.diagnostics.find((d) => d.code === 'INVALID_ENUM_VALUE');
    expect(type?.params).toMatchObject({ actual: 'aproval', suggestion: 'approval' });
    expect(type?.location).toMatchObject({ pointer: '/steps/1/type', nodeId: 'review' });
    expect(type?.location.range?.start).toMatchObject({ line: 14, column: 11 });
    const edge = result.diagnostics.find((d) => d.code === 'INVALID_TRANSITION');
    expect(edge?.location.edgeId).toBe('e2');
    expectWellFormed(result.diagnostics);
    expect(result.invalidPointers).toEqual(['/steps/1/type', '/stepz', '/transitions/1/when']);
  });

  it('accepts x- keys on nodes without a diagnostic and keeps them', () => {
    const fixed = DOCUMENT.replace('stepz: []\n', '')
      .replace('type: aproval', 'type: approval\n    approverRole: qaLead')
      .replace(', when: "true"', '');
    const { result } = validateYaml(fixed);
    expect(result.diagnostics).toEqual([]);
    expect(result.ok && result.document.steps?.[0]).toMatchObject({ 'x-layout': { x: 1, y: 2 } });
  });

  it('stops at a missing or unsupported schemaVersion', () => {
    const missing = validatePdlSchema({ key: 'Bad Key', stepz: [] });
    expect(summary(missing.diagnostics)).toEqual(['SCHEMA_VERSION_MISSING /schemaVersion']);
    const old = validatePdlSchema({ ...fullDocument(), schemaVersion: '1.0', stepz: [] });
    expect(summary(old.diagnostics)).toEqual(['SCHEMA_VERSION_UNSUPPORTED /schemaVersion']);
    expect(old.diagnostics[0]?.message).toBe(
      'schemaVersion "1.0" is not supported; supported: 1.1.',
    );
    expectWellFormed([...missing.diagnostics, ...old.diagnostics]);
  });

  it('turns one union failure into one diagnostic from the matching branch', () => {
    const provenance = [{ clause: 'source-clause:a', span: { start: 3, end: 1 } }];
    const result = validatePdlSchema({
      ...fullDocument(),
      metadata: { sourceMap: { entries: [{ pointer: '', clauses: provenance }] } },
    });
    expect(summary(result.diagnostics)).toEqual([
      'VALUE_OUT_OF_RANGE /metadata/sourceMap/entries/0/clauses/0/span/end',
    ]);
    const typeless = validatePdlSchema({
      ...fullDocument(),
      metadata: { sourceMap: { entries: [{ pointer: '', clauses: [42] }] } },
    });
    expect(summary(typeless.diagnostics)).toEqual([
      'INVALID_FIELD_TYPE /metadata/sourceMap/entries/0/clauses/0',
    ]);
    expectWellFormed([...result.diagnostics, ...typeless.diagnostics]);
  });

  it('reports deeply nested unknown keys and over-long x- keys', () => {
    const inputs = { lot: { type: 'object', fields: { qty: { type: 'integer', minimun: 1 } } } };
    const longKey = `x-${'a'.repeat(64)}`;
    const result = validatePdlSchema({
      ...fullDocument({ inputs }),
      [longKey]: 1,
      [longKey.slice(0, -1)]: 2,
    });
    expect(summary(result.diagnostics)).toEqual([
      'UNKNOWN_FIELD /inputs/lot/fields/qty/minimun',
      `UNKNOWN_FIELD /${longKey}`,
    ]);
    expectWellFormed(result.diagnostics);
  });

  it('fills message parameters for each schema code', () => {
    const result = validatePdlSchema({
      ...fullDocument({
        name: 7,
        domain: 'Bad',
        steps: [{ id: 'start', type: 'start', name: 'S' }],
        roles: { qa: { binding: 'group:qa' } },
        imports: [{ package: 'a.b', version: '1.0.0', integrity: 'x' }],
        policies: { waivers: { maxDuration: 'P400D' } },
        i18n: {
          bundles: Object.fromEntries(Array.from({ length: 31 }, (_, i) => [`l${String(i)}`, {}])),
        },
      }),
    });
    expect(result.diagnostics.map((d) => d.code).sort()).toEqual([
      'INVALID_FIELD_TYPE',
      'INVALID_FIELD_TYPE',
      'INVALID_IDENTIFIER',
      'INVALID_VERSIONED_REF',
      'LIMIT_EXCEEDED',
      'VALUE_OUT_OF_RANGE',
      'VALUE_OUT_OF_RANGE',
    ]);
    expectWellFormed(result.diagnostics);
    const name = result.diagnostics.find((d) => d.location.pointer === '/name');
    expect(name?.message).toBe('Expected a string, found a number.');
  });

  it('never throws and always emits well-formed diagnostics', () => {
    fc.assert(
      fc.property(fc.jsonValue({ maxDepth: 4 }), fc.boolean(), (value, wrap) => {
        const input = wrap ? { ...fullDocument(), steps: [value], 'x-y': value } : value;
        const result = validatePdlSchema(input);
        expect(result.ok || result.diagnostics.length > 0).toBe(true);
        expectWellFormed(result.diagnostics);
      }),
      { numRuns: RUNS },
    );
  });
});

describe('suggestions', () => {
  it('measures transpositions as one edit', () => {
    expect(editDistance('stpes', 'steps')).toBe(1);
    expect(editDistance('stepz', 'steps')).toBe(1);
    expect(editDistance('abc', 'xyz', 1)).toBe(2);
    expect(nearestName('trnsitions', ['steps', 'transitions'])).toBe('transitions');
    expect(nearestName('zzz', ['steps'])).toBeUndefined();
  });
});
