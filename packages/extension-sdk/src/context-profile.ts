import {
  ContextSourceDeclaration,
  FactSchemaV1,
  contextIssuesOf,
  formatIssuePath,
  zContextRef,
  zFactName,
  zFieldMappingRef,
  zSourceKey,
} from '@procedureos/contracts';
import type { ContextIssue } from '@procedureos/contracts';
import { z } from 'zod';
import type { ContextAdapter } from './context-adapter.js';

/**
 * Context profiles (P-05-09, D-24): what an industry package supplies to the Context Engine as
 * data, never as code. A profile declares its logical sources, how register fields map to domain
 * fields (`fm:` refs), the fact schemas it adds and one declarative derivation rule per fact
 * field (S05-DR-064, design §5.4). Core code reads profiles only through the registry; it never
 * imports an industry package.
 */

export const PREDICATE_OPS = ['EQ', 'NEQ', 'IN', 'NOT_IN', 'IS_NULL', 'IS_TRUE'] as const;
export type PredicateOp = (typeof PREDICATE_OPS)[number];
/** Nesting depth of a record filter. */
export const MAX_PREDICATE_DEPTH = 6;

/** A value a predicate compares with. */
export type PredicatePrimitive = string | number | boolean | null;
const zPrimitive = z.union([z.string().max(256), z.number(), z.boolean(), z.null()]);

/** A three-valued record filter over domain fields (Kleene logic; null compares UNKNOWN). */
export type Predicate =
  | { readonly all: readonly Predicate[] }
  | { readonly any: readonly Predicate[] }
  | { readonly not: Predicate }
  | {
      readonly field: string;
      readonly op: PredicateOp;
      readonly value?: PredicatePrimitive | readonly PredicatePrimitive[] | undefined;
    };

export const Predicate: z.ZodType<Predicate> = z.lazy(() =>
  z.union([
    z.strictObject({ all: z.array(Predicate).min(1).max(16) }),
    z.strictObject({ any: z.array(Predicate).min(1).max(16) }),
    z.strictObject({ not: Predicate }),
    z
      .strictObject({
        field: zFactName,
        op: z.enum(PREDICATE_OPS),
        value: z.union([zPrimitive, z.array(zPrimitive).max(64)]).optional(),
      })
      .refine(
        (p) =>
          p.op === 'IS_NULL' || p.op === 'IS_TRUE'
            ? p.value === undefined
            : (p.op === 'IN' || p.op === 'NOT_IN') === Array.isArray(p.value),
        { error: 'IN and NOT_IN take a list, EQ and NEQ a value, IS_NULL and IS_TRUE none' },
      ),
  ]),
);

/** Depth of a predicate; a leaf is 1. */
export function predicateDepth(p: Predicate): number {
  if ('all' in p) return 1 + Math.max(...p.all.map(predicateDepth));
  if ('any' in p) return 1 + Math.max(...p.any.map(predicateDepth));
  if ('not' in p) return 1 + predicateDepth(p.not);
  return 1;
}

/** Domain fields a predicate reads. */
export function predicateFields(p: Predicate): string[] {
  if ('all' in p) return p.all.flatMap(predicateFields);
  if ('any' in p) return p.any.flatMap(predicateFields);
  if ('not' in p) return predicateFields(p.not);
  return [p.field];
}

/** How a record's scope values decide applicability (design §5.4). */
export const ApplicabilitySpec = z.strictObject({
  combine: z.literal('ALL'),
  dimensions: z
    .array(
      z.strictObject({
        dimension: zFactName,
        recordScopeField: zFactName,
        match: z.enum(['CANONICAL_EQUALS', 'CANONICAL_IN_FAMILY']),
        whenRecordValueMissing: z.enum(['UNRESOLVED', 'NOT_CONSTRAINED']),
      }),
    )
    .min(1)
    .max(16),
});
export type ApplicabilitySpec = z.output<typeof ApplicabilitySpec>;

/** One derivation rule per fact field (S05-DR-064). */
export const DeclarativeFieldRule = z.discriminatedUnion('rule', [
  z.strictObject({
    field: zFactName,
    rule: z.literal('EXISTS_APPLICABLE'),
    source: zSourceKey,
    recordFilter: Predicate,
    applicability: ApplicabilitySpec,
  }),
  z.strictObject({ field: zFactName, rule: z.literal('SCOPE_RESOLVED') }),
  z.strictObject({
    field: zFactName,
    rule: z.literal('COLLECT_IDS'),
    sources: z.array(zSourceKey).min(1).max(10),
    of: z.literal('APPLICABLE_MATCHES_OF'),
    fields: z.array(zFactName).min(1).max(16),
  }),
  z.strictObject({ field: zFactName, rule: z.literal('SNAPSHOT_ID') }),
  z.strictObject({ field: zFactName, rule: z.literal('SCOPE_VERSION') }),
]);
export type DeclarativeFieldRule = z.output<typeof DeclarativeFieldRule>;

/** A Jira field reference, e.g. `status.name` or `customfield_10042.value`. */
export const UPSTREAM_FIELD_PATH_PATTERN =
  /^(?:[a-z][a-zA-Z0-9]{0,63}|customfield_[0-9]{1,10})(?:\.[a-zA-Z][a-zA-Z0-9]{0,63}){0,3}$/;

/** Register field → domain field mappings, addressed by an `fm:` ref (S05-DR-071). */
export const FieldMappingSetV1 = z.strictObject({
  ref: zFieldMappingRef,
  fields: z
    .record(
      zFactName,
      z.strictObject({
        path: z.string().max(200).regex(UPSTREAM_FIELD_PATH_PATTERN),
        type: z.enum(['string', 'number', 'boolean']),
      }),
    )
    .refine((fields) => Object.keys(fields).length <= 64, { error: 'At most 64 fields' }),
});
export type FieldMappingSetV1 = z.output<typeof FieldMappingSetV1>;

const distinct = (values: readonly string[]) => new Set(values).size === values.length;

export const ContextProfileV1 = z
  .strictObject({
    ref: zContextRef('profile'),
    sources: z.array(ContextSourceDeclaration).min(1).max(50),
    fieldMappings: z.array(FieldMappingSetV1).max(50),
    /** Schemas the profile adds; it may also derive built-in schemas. */
    factSchemas: z.array(FactSchemaV1).max(20),
    deriverRules: z
      .array(
        z.strictObject({
          schemaRef: zContextRef('schema'),
          rules: z.array(DeclarativeFieldRule).min(1).max(64),
        }),
      )
      .max(20),
  })
  .superRefine((profile, ctx) => {
    const issue = (path: PropertyKey[], message: string) => {
      ctx.addIssue({ code: 'custom', path, message });
    };
    if (!distinct(profile.sources.map((s) => s.key))) issue(['sources'], 'Source keys repeat');
    if (!distinct(profile.fieldMappings.map((m) => m.ref))) {
      issue(['fieldMappings'], 'Field mapping refs repeat');
    }
    if (!distinct(profile.factSchemas.map((s) => s.ref))) {
      issue(['factSchemas'], 'Fact schema refs repeat');
    }
    if (!distinct(profile.deriverRules.map((r) => r.schemaRef))) {
      issue(['deriverRules'], 'Each schema has one rule set');
    }
    const mappings = new Map(profile.fieldMappings.map((m) => [m.ref, m]));
    profile.sources.forEach((source, i) => {
      if (source.fieldMappingsRef === undefined) return;
      const mapping = mappings.get(source.fieldMappingsRef);
      if (mapping === undefined) {
        issue(['sources', i, 'fieldMappingsRef'], 'Unknown field mapping set');
        return;
      }
      source.domainFields.forEach((field, j) => {
        if (!Object.hasOwn(mapping.fields, field)) {
          issue(['sources', i, 'domainFields', j], 'The field mapping set does not map it');
        }
      });
    });
    profile.deriverRules.forEach((set, i) => {
      set.rules.forEach((rule, j) => {
        if (
          rule.rule === 'EXISTS_APPLICABLE' &&
          predicateDepth(rule.recordFilter) > MAX_PREDICATE_DEPTH
        ) {
          issue(['deriverRules', i, 'rules', j, 'recordFilter'], 'The filter nests too deep');
        }
      });
    });
  });
export type ContextProfileV1 = z.output<typeof ContextProfileV1>;

/** Field types each rule produces. */
const RULE_TYPES: Readonly<Record<DeclarativeFieldRule['rule'], readonly string[]>> = {
  EXISTS_APPLICABLE: ['nullable_boolean', 'boolean'],
  SCOPE_RESOLVED: ['nullable_boolean', 'boolean'],
  COLLECT_IDS: ['array_of_string'],
  SNAPSHOT_ID: ['string'],
  SCOPE_VERSION: ['string'],
};

export type ProfileValidation =
  | { readonly ok: true; readonly profile: ContextProfileV1 }
  | { readonly ok: false; readonly issues: readonly ContextIssue[] };

/**
 * Validates a profile against the fact schemas it derives: its own and the ones `known` supplies
 * (the registry's built-ins). Every rule names a field of its schema other than `state`, of the
 * type the rule produces and fed by the sources the schema allows; every such field has exactly
 * one rule; filters read mapped domain fields and applicability reads declared scope fields. The
 * registry answers any issue with `VALIDATION_FAILED`.
 */
export function validateContextProfile(
  value: unknown,
  known: ReadonlyMap<string, FactSchemaV1>,
): ProfileValidation {
  const parsed = ContextProfileV1.safeParse(value);
  if (!parsed.success) return { ok: false, issues: contextIssuesOf(parsed.error) };
  const profile = parsed.data;
  const issues: ContextIssue[] = [];
  const issue = (path: PropertyKey[], message: string) => {
    issues.push({ path: formatIssuePath(path), code: null, message });
  };
  const schemas = new Map(known);
  for (const schema of profile.factSchemas) schemas.set(schema.ref, schema);
  const sources = new Map(profile.sources.map((s) => [s.key, s]));

  profile.deriverRules.forEach((set, i) => {
    const schema = schemas.get(set.schemaRef);
    if (schema === undefined) {
      issue(['deriverRules', i, 'schemaRef'], 'Unknown fact schema');
      return;
    }
    const ruled = new Set<string>();
    set.rules.forEach((rule, j) => {
      const at = ['deriverRules', i, 'rules', j];
      const spec = rule.field === 'state' ? undefined : schema.fields[rule.field];
      if (spec === undefined) {
        issue([...at, 'field'], 'The field is not in the fact schema');
        return;
      }
      if (ruled.has(rule.field)) issue([...at, 'field'], 'The field already has a rule');
      ruled.add(rule.field);
      if (!RULE_TYPES[rule.rule].includes(spec.type)) {
        issue([...at, 'rule'], 'The rule does not produce the field type');
      }
      const allowed = schema.fieldSources[rule.field];
      const fromSources = (keys: readonly string[], path: PropertyKey[]) => {
        keys.forEach((key, k) => {
          if (!Array.isArray(allowed) || !allowed.includes(key)) {
            issue(
              keys.length > 1 ? [...path, k] : path,
              'The schema does not source the field here',
            );
          }
          if (!sources.has(key)) issue(keys.length > 1 ? [...path, k] : path, 'Unknown source');
        });
      };
      switch (rule.rule) {
        case 'EXISTS_APPLICABLE': {
          fromSources([rule.source], [...at, 'source']);
          const source = sources.get(rule.source);
          if (source === undefined) break;
          for (const field of new Set(predicateFields(rule.recordFilter))) {
            if (!source.domainFields.includes(field)) {
              issue([...at, 'recordFilter'], 'The filter reads a field the source does not map');
            }
          }
          rule.applicability.dimensions.forEach((d, k) => {
            if (!source.scopeFields.includes(d.recordScopeField)) {
              issue(
                [...at, 'applicability', 'dimensions', k, 'recordScopeField'],
                'The source does not carry this scope field',
              );
            }
          });
          break;
        }
        case 'COLLECT_IDS': {
          fromSources(rule.sources, [...at, 'sources']);
          rule.fields.forEach((field, k) => {
            const target = set.rules.find((r) => r.field === field);
            if (target?.rule !== 'EXISTS_APPLICABLE') {
              issue([...at, 'fields', k], 'Collects matches of EXISTS_APPLICABLE fields only');
            }
          });
          break;
        }
        case 'SCOPE_RESOLVED':
        case 'SCOPE_VERSION':
          if (allowed !== 'SCOPE')
            issue([...at, 'rule'], 'The schema does not source it from scope');
          break;
        case 'SNAPSHOT_ID':
          if (allowed !== 'SYSTEM')
            issue([...at, 'rule'], 'The schema does not source it from the system');
          break;
      }
    });
    for (const field of Object.keys(schema.fields)) {
      if (field !== 'state' && !ruled.has(field)) {
        issue(['deriverRules', i, 'rules'], `No rule derives ${field}`);
      }
    }
  });
  return issues.length > 0 ? { ok: false, issues } : { ok: true, profile };
}

/**
 * The context part of the `ExtensionRegistry` an `IndustryModule` writes to at composition time
 * (S19 design §4.5 proposal P4; S00 §15). Registration is synchronous and process-global; a
 * repeated ref with other content fails boot with `VALIDATION_FAILED`.
 */
export interface ContextExtensionRegistry {
  /** Adapters first: profiles name them. */
  registerContextAdapter(adapter: ContextAdapter): void;
  registerContextProfile(profile: ContextProfileV1): void;
}
