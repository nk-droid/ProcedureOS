import { describe, expect, it } from 'vitest';
import { InputsSchema, OutputsSchema, VariablesSchema } from '../../src/index.js';
import { issues, yaml } from './support.js';

describe('inputs (§4.1.3, S06-DR-009, S06-DR-012)', () => {
  it('accepts typed inputs with defaults, constraints and extensions', () => {
    const inputs = yaml(
      [
        'batchId: {type: string, required: true, constraints: {maxLength: 40, pattern: "^B[0-9]+$"}}',
        'qty: {type: integer, default: 10, label: Quantity}',
        'tolerance: {type: decimal, default: "0.05", constraints: {min: "0", max: "1"}}',
        'grade: {type: enum, values: [A, B], default: A, sensitivity: CONFIDENTIAL}',
        'approved: {type: nullable_boolean, default: null}',
        'lot: {type: object, fields: {id: {type: string, required: true}}, x-ui: {wide: true}}',
        'note: {type: string, provenance: ["source-clause:SOP-12.4.1"]}',
        '',
      ].join('\n'),
    );
    expect(issues(InputsSchema, inputs)).toEqual([]);
  });

  it.each([
    ['too long', `a${'b'.repeat(127)}`],
    ['uppercase start', 'BatchId'],
    ['dash', 'batch-id'],
    ['reserved word', 'process'],
  ])('rejects an input ID that is %s', (_name, id) => {
    expect(issues(InputsSchema, { [id]: { type: 'string' } })).toEqual([
      `INVALID_IDENTIFIER /${id}`,
    ]);
  });

  it('limits inputs to 200', () => {
    const inputs = Object.fromEntries(
      Array.from({ length: 201 }, (_, i) => [`in${String(i)}`, { type: 'string' }]),
    );
    expect(issues(InputsSchema, inputs)).toEqual(['LIMIT_EXCEEDED ']);
    delete inputs['in0'];
    expect(issues(InputsSchema, inputs)).toEqual([]);
  });

  it.each([
    [{ type: 'integer', default: '10' }, 'INVALID_FIELD_TYPE /x/default'],
    [{ type: 'decimal', default: 0.05 }, 'INVALID_FIELD_TYPE /x/default'],
    [{ type: 'enum', values: ['A'], default: 'B' }, 'INVALID_FIELD_TYPE /x/default'],
    [{ type: 'string', default: null }, 'INVALID_FIELD_TYPE /x/default'],
    [{ type: 'string', sensitivity: 'SECRET' }, 'INVALID_ENUM_VALUE /x/sensitivity'],
    [
      { type: 'string', constraints: { maxLength: 5000 } },
      'VALUE_OUT_OF_RANGE /x/constraints/maxLength',
    ],
    [{ type: 'string', constraints: { min: 'zero' } }, 'INVALID_FIELD_TYPE /x/constraints/min'],
    [{ type: 'string', constraints: { size: 1 } }, 'UNKNOWN_FIELD /x/constraints/size'],
    [{ type: 'string', label: 'x'.repeat(501) }, 'LIMIT_EXCEEDED /x/label'],
    [{ type: 'string', requird: true }, 'UNKNOWN_FIELD /x/requird'],
    [{ type: 'string', provenance: ['clause:1'] }, 'INVALID_VERSIONED_REF /x/provenance/0'],
    [{ required: true }, 'REQUIRED_FIELD_MISSING /x/type'],
  ])('rejects %j', (decl, expected) => {
    expect(issues(InputsSchema, { x: decl })).toEqual([expected]);
  });

  it('accepts null for nullable inputs', () => {
    expect(issues(InputsSchema, { x: { type: 'string', nullable: true, default: null } })).toEqual(
      [],
    );
  });
});

describe('outputs and variables', () => {
  it('requires an output expression', () => {
    expect(issues(OutputsSchema, { result: { type: 'string', from: 'vars.result' } })).toEqual([]);
    expect(issues(OutputsSchema, { result: { type: 'string' } })).toEqual([
      'REQUIRED_FIELD_MISSING /result/from',
    ]);
    expect(issues(OutputsSchema, { result: { type: 'string', from: '' } })).toEqual([
      'VALUE_OUT_OF_RANGE /result/from',
    ]);
  });

  it('type-checks initial values', () => {
    expect(issues(VariablesSchema, { count: { type: 'integer', initial: 0 } })).toEqual([]);
    expect(issues(VariablesSchema, { count: { type: 'integer', initial: 'zero' } })).toEqual([
      'INVALID_FIELD_TYPE /count/initial',
    ]);
  });

  it('keeps input, output and variable namespaces apart', () => {
    const decl = { type: 'string' };
    expect(issues(InputsSchema, { lot: decl })).toEqual([]);
    expect(issues(VariablesSchema, { lot: decl })).toEqual([]);
  });
});
