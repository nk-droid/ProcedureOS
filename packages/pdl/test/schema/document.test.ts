import { describe, expect, expectTypeOf, it } from 'vitest';
import {
  FULL_REQUIRED_FIELDS,
  PdlDocumentSchema,
  PdlFragmentSchema,
  pdlDocumentSchema,
  type PdlDocument,
  type PdlFragment,
} from '../../src/index.js';
import { fullDocument, issues, yaml } from './support.js';

const EVALUATION_CONTEXT = {
  evaluationTime: { type: 'datetime_utc', source: 'trusted_runtime_per_evaluation' },
  retryAndReplay: 'reuse_recorded_evaluation_time',
};

describe('top level (S06-DR-006, S06-DR-007, S06-DR-010)', () => {
  it('accepts a minimal FULL procedure and a minimal FRAGMENT', () => {
    expect(issues(PdlDocumentSchema, fullDocument())).toEqual([]);
    expect(issues(PdlFragmentSchema, { schemaVersion: '1.1', key: 'quality.release' })).toEqual([]);
  });

  it('accepts a parsed YAML document with null-prototype objects', () => {
    const value = yaml(
      [
        'schemaVersion: "1.1"',
        'key: quality.release',
        'inputs:',
        '  batchId: {type: string, required: true}',
        'roles:',
        '  inspector: {binding: "role-mapping:quality-inspector"}',
        '',
      ].join('\n'),
    );
    expect(issues(PdlFragmentSchema, value)).toEqual([]);
  });

  it('reports SCHEMA_VERSION_MISSING and SCHEMA_VERSION_UNSUPPORTED', () => {
    const rest = Object.fromEntries(
      Object.entries(fullDocument()).filter(([key]) => key !== 'schemaVersion'),
    );
    expect(issues(PdlDocumentSchema, rest)).toEqual(['SCHEMA_VERSION_MISSING /schemaVersion']);
    expect(issues(PdlDocumentSchema, fullDocument({ schemaVersion: '1.0' }))).toEqual([
      'SCHEMA_VERSION_UNSUPPORTED /schemaVersion',
    ]);
    // Unquoted `schemaVersion: 1.1` in YAML is a number.
    expect(issues(PdlDocumentSchema, fullDocument({ schemaVersion: 1.1 }))).toEqual([
      'SCHEMA_VERSION_UNSUPPORTED /schemaVersion',
    ]);
  });

  it('requires every FULL field in FULL mode only', () => {
    const fragment = { schemaVersion: '1.1', key: 'quality.release' };
    expect(issues(PdlDocumentSchema, fragment)).toEqual(
      FULL_REQUIRED_FIELDS.map((field) => `REQUIRED_FIELD_MISSING /${field}`).sort(),
    );
    expect(issues(pdlDocumentSchema('FRAGMENT'), fragment)).toEqual([]);
    expect(issues(PdlFragmentSchema, { schemaVersion: '1.1' })).toEqual([
      'REQUIRED_FIELD_MISSING /key',
    ]);
  });

  it.each([
    ['key', 'Quality.Release', 'INVALID_IDENTIFIER'],
    ['key', `a${'.b'.repeat(8)}`, 'INVALID_IDENTIFIER'],
    ['domain', 'Manufacturing', 'INVALID_IDENTIFIER'],
    ['releaseVersion', '1.0', 'INVALID_FIELD_TYPE'],
    ['releaseVersion', '1.0.0+build.1', 'INVALID_FIELD_TYPE'],
    ['name', 'x'.repeat(501), 'LIMIT_EXCEEDED'],
    ['description', 'x'.repeat(10_001), 'LIMIT_EXCEEDED'],
    ['name', 42, 'INVALID_FIELD_TYPE'],
    ['steps', Array.from({ length: 501 }, () => ({})), 'LIMIT_EXCEEDED'],
    ['transitions', Array.from({ length: 1501 }, () => ({})), 'LIMIT_EXCEEDED'],
  ])('rejects %s = %j with %s', (field, value, code) => {
    expect(issues(PdlDocumentSchema, fullDocument({ [field]: value }))).toEqual([
      `${code} /${field}`,
    ]);
  });

  it('accepts the limits themselves', () => {
    const atLimits = fullDocument({
      name: 'x'.repeat(500),
      description: 'x'.repeat(10_000),
      steps: Array.from({ length: 500 }, () => ({})),
      releaseVersion: '2.0.0-rc.1',
    });
    expect(issues(PdlDocumentSchema, atLimits)).toEqual([]);
  });
});

describe('unknown fields and x- extensions (S06-DR-008)', () => {
  it('reports each unknown top-level key at its own pointer', () => {
    expect(issues(PdlDocumentSchema, fullDocument({ stepz: [], 'x-Bad': 1 }))).toEqual([
      'UNKNOWN_FIELD /stepz',
      'UNKNOWN_FIELD /x-Bad',
    ]);
  });

  it('keeps x- values in the typed document', () => {
    const result = PdlDocumentSchema.parse(fullDocument({ 'x-layout': { zoom: 2 } }));
    expect(result['x-layout']).toEqual({ zoom: 2 });
  });

  it('limits x- values to 64 KiB', () => {
    const big = 'x'.repeat(65_536);
    expect(issues(PdlDocumentSchema, fullDocument({ 'x-big': big }))).toEqual([
      'LIMIT_EXCEEDED /x-big',
    ]);
    expect(issues(PdlDocumentSchema, fullDocument({ 'x-ok': big.slice(2) }))).toEqual([]);
  });

  it('reports unknown keys and child errors in one pass', () => {
    expect(issues(PdlDocumentSchema, fullDocument({ stepz: [], domain: 'Bad' }))).toEqual([
      'INVALID_IDENTIFIER /domain',
      'UNKNOWN_FIELD /stepz',
    ]);
  });

  it('rejects x- keys on closed objects', () => {
    const value = fullDocument({ evaluationContext: { ...EVALUATION_CONTEXT, 'x-note': 1 } });
    expect(issues(PdlDocumentSchema, value)).toEqual(['UNKNOWN_FIELD /evaluationContext/x-note']);
  });
});

describe('evaluation context and qualification scope (§4.1.4, §4.1.5)', () => {
  it('accepts the fixed evaluation context', () => {
    expect(
      issues(PdlDocumentSchema, fullDocument({ evaluationContext: EVALUATION_CONTEXT })),
    ).toEqual([]);
  });

  it('rejects other evaluation sources', () => {
    const value = fullDocument({
      evaluationContext: { ...EVALUATION_CONTEXT, retryAndReplay: 'reevaluate' },
    });
    expect(issues(PdlDocumentSchema, value)).toEqual([
      'INVALID_ENUM_VALUE /evaluationContext/retryAndReplay',
    ]);
  });

  it('requires an evaluation context with decision rules or a context contract', () => {
    expect(issues(PdlDocumentSchema, fullDocument({ decisionRules: {} }))).toEqual([
      'REQUIRED_FIELD_MISSING /evaluationContext',
    ]);
    expect(issues(PdlDocumentSchema, fullDocument({ contextContract: {} }))).toEqual([
      'REQUIRED_FIELD_MISSING /evaluationContext',
    ]);
    const declared = fullDocument({ decisionRules: {}, evaluationContext: EVALUATION_CONTEXT });
    expect(issues(PdlDocumentSchema, declared)).toEqual([]);
  });

  it('checks the qualification scope shape', () => {
    const scope = {
      kind: 'component_revision',
      bindings: { partNumber: 'inputs.partNumber' },
      missingDimension: 'require_identity_review',
      broadening: 'explicit_reviewed_scope_version_only',
      membership: { ref: 'schema:scope.members@1.0.0' },
    };
    expect(issues(PdlDocumentSchema, fullDocument({ qualificationScope: scope }))).toEqual([]);
    const bad = { ...scope, membership: { ref: 'schema:scope.members' } };
    expect(issues(PdlDocumentSchema, fullDocument({ qualificationScope: bad }))).toEqual([
      'INVALID_VERSIONED_REF /qualificationScope/membership/ref',
    ]);
  });
});

describe('exported types', () => {
  it('infers the document types', () => {
    expectTypeOf<PdlDocument['key']>().toEqualTypeOf<string>();
    expectTypeOf<PdlDocument['schemaVersion']>().toEqualTypeOf<'1.1'>();
    expectTypeOf<PdlFragment['releaseVersion']>().toEqualTypeOf<string | undefined>();
    expectTypeOf<NonNullable<PdlDocument['inputs']>[string]['required']>().toEqualTypeOf<
      boolean | undefined
    >();
  });
});
