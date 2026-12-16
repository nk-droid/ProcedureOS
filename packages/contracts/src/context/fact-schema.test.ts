import { describe, expect, it } from 'vitest';
import { SRS_8_5_DECLARATION } from '../../test/fixtures/context/srs-8-5.js';
import {
  BUILTIN_FACT_SCHEMAS,
  FactSchemaV1,
  SCOPED_QUALITY_CONTEXT_SCHEMA_V1,
  factFieldNames,
} from './fact-schema.js';

/** T05-004: `FactSchemaV1` and the built-in `schema:scoped-quality-context@1.0.0` (S05-DR-046). */

const schema = SCOPED_QUALITY_CONTEXT_SCHEMA_V1;
const fails = (value: unknown) => !FactSchemaV1.safeParse(value).success;

describe('schema:scoped-quality-context@1.0.0', () => {
  it('is a valid fact schema and the only built-in', () => {
    expect(FactSchemaV1.parse(schema)).toEqual(schema);
    expect(BUILTIN_FACT_SCHEMAS.map((s) => s.ref)).toEqual(['schema:scoped-quality-context@1.0.0']);
  });

  it('types exactly the fields the SRS §8.5 contextFacts block declares', () => {
    const declared = SRS_8_5_DECLARATION.contextFacts.qualityContext.fields;
    expect(factFieldNames(schema)).toEqual([
      'state',
      ...Object.keys(declared)
        .filter((f) => f !== 'state')
        .sort(),
    ]);
    for (const [name, field] of Object.entries(declared)) {
      expect(schema.fields[name]?.type).toBe(field.type);
    }
  });

  it('requires the four booleans to be known for state known', () => {
    expect(schema.knownRequires).toEqual({
      nonNullFields: [
        'scopeResolved',
        'applicableUnresolvedFinding',
        'requiredEffectivenessUnverified',
        'nonWaivableBlocker',
      ],
      requiredCoverage: 'COMPLETE_WITHIN_DECLARED_SCOPE',
    });
  });

  it('never lets an unknown finding list read as an empty one', () => {
    expect(schema.fields['sourceFindingIds']?.nullable).toBe(true);
  });
});

describe('FactSchemaV1 refinements', () => {
  it('rejects a state field that is not the FactState enum', () => {
    expect(
      fails({
        ...schema,
        fields: {
          ...schema.fields,
          state: { type: 'enum', nullable: false, values: ['known', 'unknown'] },
        },
      }),
    ).toBe(true);
    expect(
      fails({
        ...schema,
        fields: { ...schema.fields, state: { type: 'string', nullable: false } },
      }),
    ).toBe(true);
  });

  it('rejects values on non-enum fields and a non-nullable nullable_boolean', () => {
    expect(
      fails({
        ...schema,
        fields: {
          ...schema.fields,
          snapshotId: { type: 'string', nullable: false, values: ['a'] },
        },
      }),
    ).toBe(true);
    expect(
      fails({
        ...schema,
        fields: { ...schema.fields, scopeResolved: { type: 'nullable_boolean', nullable: false } },
      }),
    ).toBe(true);
  });

  it('rejects a field without sources and sources for an unknown field', () => {
    const fieldSources = Object.fromEntries(
      Object.entries(schema.fieldSources).filter(([field]) => field !== 'scopeVersion'),
    );
    expect(fails({ ...schema, fieldSources })).toBe(true);
    expect(fails({ ...schema, fieldSources: { ...schema.fieldSources, ghost: 'SYSTEM' } })).toBe(
      true,
    );
  });

  it('rejects non-null requirements on unknown or state fields', () => {
    for (const nonNullFields of [['ghost'], ['state'], ['scopeResolved', 'scopeResolved']]) {
      expect(fails({ ...schema, knownRequires: { ...schema.knownRequires, nonNullFields } })).toBe(
        true,
      );
    }
  });

  it('rejects an unknown field type and a non-schema ref', () => {
    expect(
      fails({
        ...schema,
        fields: { ...schema.fields, scopeVersion: { type: 'date', nullable: true } },
      }),
    ).toBe(true);
    expect(fails({ ...schema, ref: 'adapter:scoped-quality-context@1.0.0' })).toBe(true);
  });
});
