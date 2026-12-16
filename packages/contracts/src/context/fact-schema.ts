import { z } from 'zod';
import { CANONICAL_ENUMS } from '../enums.js';
import { FactFieldType } from './enums.js';
import { FACT_NAME_PATTERN, zContextRef, zFactName, zSourceKey } from './ids.js';
import type { ContextVersionedRef } from './ids.js';
import { addDetailIssue } from './issues.js';

/**
 * Fact schemas (S05-DR-045 – DR-048, design §4.2; IF-14). A schema types the fields of one
 * context fact, names the sources each field depends on, and states what `known` requires.
 * Schemas are immutable: additive optional fields take a minor version, removals and type changes
 * a major one (S05-DR-048).
 */

/** Most fields one fact schema declares. */
export const MAX_FACT_FIELDS = 64;
/** Most values of an `enum` field. */
export const MAX_ENUM_VALUES = 64;
/** Most sources one field depends on. */
export const MAX_FIELD_SOURCES = 20;

const zEnumValue = z
  .string()
  .max(64)
  .regex(/^[a-z][a-z0-9_]{0,63}$/);

export const FactFieldSpec = z.strictObject({
  type: FactFieldType,
  /** `null` stands for "not known" (CDR-005); `nullable_boolean` fields are always nullable. */
  nullable: z.boolean(),
  /** `enum` fields only: the allowed values, lowercase. */
  values: z.array(zEnumValue).min(1).max(MAX_ENUM_VALUES).optional(),
});
export type FactFieldSpec = z.output<typeof FactFieldSpec>;

/** Where a field's value comes from: contract sources, the resolved scope, or the system. */
export const FieldSourceSpec = z.union([
  z.array(zSourceKey).min(1).max(MAX_FIELD_SOURCES),
  z.literal('SCOPE'),
  z.literal('SYSTEM'),
]);
export type FieldSourceSpec = z.output<typeof FieldSourceSpec>;

/** The state field's values: S00 §9 `FactState`. */
export const FACT_STATE_VALUES: readonly string[] = CANONICAL_ENUMS.FactState;

const fieldsRecord = <T extends z.ZodType>(value: T) =>
  z.record(zFactName, value).refine((record) => Object.keys(record).length <= MAX_FACT_FIELDS, {
    error: `At most ${String(MAX_FACT_FIELDS)} fields`,
  });

export const FactSchemaV1 = z
  .strictObject({
    ref: zContextRef('schema'),
    stateField: z.literal('state'),
    fields: fieldsRecord(FactFieldSpec),
    knownRequires: z.strictObject({
      nonNullFields: z.array(zFactName).max(MAX_FACT_FIELDS),
      requiredCoverage: z.literal('COMPLETE_WITHIN_DECLARED_SCOPE'),
    }),
    fieldSources: fieldsRecord(FieldSourceSpec),
  })
  .superRefine((schema, ctx) => {
    const fields = schema.fields as Record<string, FactFieldSpec | undefined>;
    const state = fields['state'];
    if (
      state?.type !== 'enum' ||
      state.nullable ||
      !sameSet(state.values ?? [], FACT_STATE_VALUES)
    ) {
      addDetailIssue(
        ctx,
        ['fields', 'state'],
        null,
        'The state field must be a non-nullable enum of known, unknown, stale and conflict',
      );
    }
    for (const [name, spec] of Object.entries(schema.fields)) {
      if ((spec.type === 'enum') !== (spec.values !== undefined)) {
        addDetailIssue(
          ctx,
          ['fields', name, 'values'],
          null,
          'Values are required for enum fields only',
        );
      }
      if (spec.values !== undefined && new Set(spec.values).size !== spec.values.length) {
        addDetailIssue(ctx, ['fields', name, 'values'], null, 'Enum values must be unique');
      }
      if (spec.type === 'nullable_boolean' && !spec.nullable) {
        addDetailIssue(
          ctx,
          ['fields', name, 'nullable'],
          null,
          'nullable_boolean fields are nullable',
        );
      }
      if (name !== 'state' && !Object.hasOwn(schema.fieldSources, name)) {
        addDetailIssue(
          ctx,
          ['fieldSources', name],
          null,
          'Every field except state names its sources',
        );
      }
    }
    for (const name of Object.keys(schema.fieldSources)) {
      if (name === 'state' || !Object.hasOwn(schema.fields, name)) {
        addDetailIssue(
          ctx,
          ['fieldSources', name],
          null,
          'Sources are declared for schema fields only',
        );
      }
    }
    const seen = new Set<string>();
    schema.knownRequires.nonNullFields.forEach((name, i) => {
      if (name === 'state' || !Object.hasOwn(schema.fields, name) || seen.has(name)) {
        addDetailIssue(
          ctx,
          ['knownRequires', 'nonNullFields', i],
          null,
          'Non-null fields are distinct schema fields other than state',
        );
      }
      seen.add(name);
    });
  });
export type FactSchemaV1 = z.output<typeof FactSchemaV1>;

function sameSet(a: readonly string[], b: readonly string[]): boolean {
  return a.length === b.length && a.every((value) => b.includes(value));
}

/** The fields a fact schema types, with the state field first. */
export function factFieldNames(schema: FactSchemaV1): string[] {
  return [
    'state',
    ...Object.keys(schema.fields)
      .filter((name) => name !== 'state')
      .sort(),
  ];
}

/** `<fact>.<field>` or `<field>`. */
export const FACT_PATH_PATTERN = new RegExp(
  `^${FACT_NAME_PATTERN.source.slice(1, -1)}(?:\\.${FACT_NAME_PATTERN.source.slice(1, -1)})?$`,
);

// ---------------------------------------------------------------------------------------------
// Built-in schema `schema:scoped-quality-context@1.0.0` (S05-DR-046, SRS §8.5)

export const SCOPED_QUALITY_CONTEXT_SCHEMA_REF =
  'schema:scoped-quality-context@1.0.0' as ContextVersionedRef;

const nullableBoolean = { type: 'nullable_boolean', nullable: true } as const;

/**
 * The SRS §8.5 quality-context schema. `known` requires the four booleans to be non-null and
 * every source of each to be complete within its declared scope. `sourceFindingIds` and
 * `scopeVersion` are nullable: an unknown list is `null`, never an empty "no findings" list
 * (CDR-005).
 */
export const SCOPED_QUALITY_CONTEXT_SCHEMA_V1: FactSchemaV1 = {
  ref: SCOPED_QUALITY_CONTEXT_SCHEMA_REF,
  stateField: 'state',
  fields: {
    state: { type: 'enum', nullable: false, values: ['known', 'unknown', 'stale', 'conflict'] },
    scopeResolved: nullableBoolean,
    applicableUnresolvedFinding: nullableBoolean,
    requiredEffectivenessUnverified: nullableBoolean,
    nonWaivableBlocker: nullableBoolean,
    sourceFindingIds: { type: 'array_of_string', nullable: true },
    snapshotId: { type: 'string', nullable: false },
    scopeVersion: { type: 'string', nullable: true },
  },
  knownRequires: {
    nonNullFields: [
      'scopeResolved',
      'applicableUnresolvedFinding',
      'requiredEffectivenessUnverified',
      'nonWaivableBlocker',
    ],
    requiredCoverage: 'COMPLETE_WITHIN_DECLARED_SCOPE',
  },
  fieldSources: {
    scopeResolved: 'SCOPE',
    applicableUnresolvedFinding: ['qualityFindingRegister'],
    requiredEffectivenessUnverified: ['correctiveActionRegister'],
    nonWaivableBlocker: ['qualityFindingRegister'],
    sourceFindingIds: ['qualityFindingRegister', 'correctiveActionRegister'],
    snapshotId: 'SYSTEM',
    scopeVersion: 'SCOPE',
  },
};

/** Schemas every tenant has (materialized by `ensureBuiltins`, design §3.2). */
export const BUILTIN_FACT_SCHEMAS: readonly FactSchemaV1[] = [SCOPED_QUALITY_CONTEXT_SCHEMA_V1];
