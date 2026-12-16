import { describe, expect, it } from 'vitest';
import { z } from '../../src/common/zod.js';
import {
  extensibleObject,
  IdSchema,
  idRecord,
  issueCode,
  keyRefSchema,
  versionedRefSchema,
} from '../../src/schema/refine.js';
import {
  FieldDeclSchema,
  formatTypeRef,
  parseTypeRef,
  TypeRefSchema,
  valueMatchesDecl,
} from '../../src/schema/types.js';
import { issues } from './support.js';

describe('TypeRef grammar (§4.1.3)', () => {
  it.each([
    ['string', 'string'],
    ['boolean', 'boolean'],
    ['nullable_boolean', 'boolean'],
    ['integer', 'integer'],
    ['decimal', 'decimal'],
    ['datetime_utc', 'datetime_utc'],
    ['duration', 'duration'],
    ['enum', 'enum'],
    ['object', 'object'],
    ['array_of_string', 'array<string>'],
    ['array<decimal>', 'array<decimal>'],
    ['array<array<enum>>', 'array<array<enum>>'],
    ['array<array_of_string>', 'array<array<string>>'],
    ['schema:quality.lot@1.2.0', 'schema:quality.lot@1.2.0'],
    ['array<schema:quality.lot@1.2.0-rc.1>', 'array<schema:quality.lot@1.2.0-rc.1>'],
  ])('parses %s as %s', (text, normalized) => {
    const result = parseTypeRef(text);
    expect(result.ok && formatTypeRef(result.type)).toBe(normalized);
    expect(issues(TypeRefSchema, text)).toEqual([]);
  });

  it('marks nullable_boolean as nullable', () => {
    expect(parseTypeRef('nullable_boolean')).toEqual({
      ok: true,
      type: { kind: 'boolean', nullable: true },
    });
  });

  it.each([
    ['list<string>', 'INVALID_ENUM_VALUE'],
    ['String', 'INVALID_ENUM_VALUE'],
    ['array<>', 'INVALID_ENUM_VALUE'],
    ['array<string', 'INVALID_ENUM_VALUE'],
    ['', 'INVALID_ENUM_VALUE'],
    ['schema:quality.lot', 'INVALID_VERSIONED_REF'],
    ['schema:Quality@1.0.0', 'INVALID_VERSIONED_REF'],
    ['array<array<array<array<array<string>>>>>', 'LIMIT_EXCEEDED'],
  ])('rejects %j with %s', (text, code) => {
    expect(parseTypeRef(text)).toEqual({ ok: false, code });
    expect(issues(TypeRefSchema, text)).toEqual([`${code} `]);
  });

  it('accepts four levels of array nesting', () => {
    expect(parseTypeRef('array<array<array<array<string>>>>').ok).toBe(true);
  });
});

describe('field declarations', () => {
  it('requires values for enums and fields for objects', () => {
    expect(issues(FieldDeclSchema, { type: 'enum' })).toEqual(['REQUIRED_FIELD_MISSING /values']);
    expect(issues(FieldDeclSchema, { type: 'array<object>' })).toEqual([
      'REQUIRED_FIELD_MISSING /fields',
    ]);
    expect(issues(FieldDeclSchema, { type: 'enum', values: ['OPEN', 'closed'] })).toEqual([]);
  });

  it('rejects values and fields on other types', () => {
    expect(issues(FieldDeclSchema, { type: 'string', values: ['A'] })).toEqual([
      'INVALID_FIELD_TYPE /values',
    ]);
    const fields = { a: { type: 'string' } };
    expect(issues(FieldDeclSchema, { type: 'string', fields })).toEqual([
      'INVALID_FIELD_TYPE /fields',
    ]);
  });

  it('checks enum values', () => {
    expect(issues(FieldDeclSchema, { type: 'enum', values: ['A', 'B', 'A'] })).toEqual([
      'DUPLICATE_IDENTIFIER /values/2',
    ]);
    expect(issues(FieldDeclSchema, { type: 'enum', values: [] })).toEqual([
      'VALUE_OUT_OF_RANGE /values',
    ]);
    expect(issues(FieldDeclSchema, { type: 'enum', values: ['has space'] })).toEqual([
      'INVALID_IDENTIFIER /values/0',
    ]);
    const many = Array.from({ length: 201 }, (_, i) => `V${String(i)}`);
    expect(issues(FieldDeclSchema, { type: 'enum', values: many })).toEqual([
      'LIMIT_EXCEEDED /values',
    ]);
  });

  it('validates nested object fields', () => {
    const decl = {
      type: 'object',
      fields: {
        lot: { type: 'object', fields: { qty: { type: 'integr' }, Bad: { type: 'string' } } },
      },
    };
    expect(issues(FieldDeclSchema, decl)).toEqual([
      'INVALID_ENUM_VALUE /fields/lot/fields/qty/type',
      'INVALID_IDENTIFIER /fields/lot/fields/Bad',
    ]);
  });

  it('rejects unknown keys in a field declaration', () => {
    expect(issues(FieldDeclSchema, { type: 'string', lable: 'x' })).toEqual([
      'UNKNOWN_FIELD /lable',
    ]);
  });
});

describe('values against declarations', () => {
  const lot = {
    type: 'object',
    fields: { id: { type: 'string', required: true }, qty: { type: 'integer' } },
  };
  it.each<[string, Parameters<typeof valueMatchesDecl>[1], unknown, boolean]>([
    ['string', { type: 'string' }, 'a', true],
    ['string', { type: 'string' }, 1, false],
    ['null without nullable', { type: 'string' }, null, false],
    ['null with nullable', { type: 'string', nullable: true }, null, true],
    ['nullable_boolean', { type: 'nullable_boolean' }, null, true],
    ['integer', { type: 'integer' }, 3, true],
    ['integer fraction', { type: 'integer' }, 3.5, false],
    ['decimal string', { type: 'decimal' }, '-12.50', true],
    ['decimal number', { type: 'decimal' }, 12.5, false],
    ['decimal leading zero', { type: 'decimal' }, '01', false],
    ['datetime_utc', { type: 'datetime_utc' }, '2026-12-16T09:30:00Z', true],
    ['datetime_utc offset', { type: 'datetime_utc' }, '2026-12-16T09:30:00+01:00', false],
    ['duration', { type: 'duration' }, 'PT30M', true],
    ['duration bad', { type: 'duration' }, '30m', false],
    ['enum member', { type: 'enum', values: ['A', 'B'] }, 'B', true],
    ['enum other', { type: 'enum', values: ['A', 'B'] }, 'C', false],
    ['array', { type: 'array_of_string' }, ['a', 'b'], true],
    ['array mixed', { type: 'array_of_string' }, ['a', 1], false],
    ['object', lot, { id: 'L1', qty: 2 }, true],
    ['object missing required', lot, { qty: 2 }, false],
    ['object extra key', lot, { id: 'L1', extra: 1 }, false],
    ['schema ref', { type: 'schema:quality.lot@1.0.0' }, { any: 1 }, true],
    ['bad type', { type: 'nope' }, 'a', false],
  ])('%s', (_name, decl, value, expected) => {
    expect(valueMatchesDecl(value, decl)).toBe(expected);
  });
});

describe('building blocks', () => {
  it('accepts 64-character identifiers and rejects longer ones and reserved words', () => {
    expect(issues(IdSchema, `a${'b'.repeat(63)}`)).toEqual([]);
    expect(issues(IdSchema, `a${'b'.repeat(127)}`)).toEqual(['INVALID_IDENTIFIER ']);
    for (const word of ['this', 'process', 'globalThis', 'if', 'return']) {
      expect(issues(IdSchema, word)).toEqual(['INVALID_IDENTIFIER ']);
    }
  });

  it('checks versioned and key references', () => {
    expect(issues(versionedRefSchema(['form']), 'form:intake@1.0.0')).toEqual([]);
    expect(issues(versionedRefSchema(['form']), 'evidence:intake@1.0.0')).toEqual([
      'INVALID_VERSIONED_REF ',
    ]);
    expect(issues(keyRefSchema(['role-mapping']), 'role-mapping:qa:lead')).toEqual([]);
    expect(issues(keyRefSchema(['role-mapping']), 'role:qa')).toEqual(['INVALID_VERSIONED_REF ']);
  });

  it('checks record keys and counts even when values fail', () => {
    const schema = idRecord(z.int(), 2);
    expect(issues(schema, { a: 1, B: 'x', c: 3 })).toEqual([
      'INVALID_FIELD_TYPE /B',
      'INVALID_IDENTIFIER /B',
      'LIMIT_EXCEEDED ',
    ]);
  });

  it('maps built-in issues to catalogue codes', () => {
    const schema = extensibleObject({ n: z.int().min(1).max(3), s: z.string().max(2) });
    expect(issues(schema, { n: 9, s: 'abc' })).toEqual([
      'LIMIT_EXCEEDED /s',
      'VALUE_OUT_OF_RANGE /n',
    ]);
    expect(issues(schema, { n: 0, s: 'a' })).toEqual(['VALUE_OUT_OF_RANGE /n']);
    expect(issues(schema, { s: 'a' })).toEqual(['REQUIRED_FIELD_MISSING /n']);
    const result = schema.safeParse('text');
    expect(result.error?.issues.map((issue) => issueCode(issue, 'text'))).toEqual([
      'INVALID_FIELD_TYPE',
    ]);
  });
});
