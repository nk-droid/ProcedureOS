import { ISO_DURATION_PATTERN } from '@procedureos/contracts';
import type { core } from 'zod';
import { DOCUMENT_LIMITS } from '../common/limits.js';
import { parseVersionedRef } from '../common/refs.js';
import { z } from '../common/zod.js';
import { addPdlIssue, closedObject, idRecord, LabelSchema } from './refine.js';

/** TypeRef grammar of design §4.1.3 (T06-005). */

export const SCALAR_TYPE_NAMES = [
  'string',
  'boolean',
  'integer',
  'decimal',
  'datetime_utc',
  'duration',
  'enum',
  'object',
] as const;
export type ScalarTypeName = (typeof SCALAR_TYPE_NAMES)[number];

/** Shorthands accepted in source and normalized away (§4.1.20). */
export const TYPE_SHORTHANDS = ['nullable_boolean', 'array_of_string'] as const;

/** `array<…>` nests at most this deep. */
export const MAX_ARRAY_NESTING = 4;

export type TypeRef =
  | { readonly kind: ScalarTypeName; readonly nullable?: true }
  | { readonly kind: 'array'; readonly items: TypeRef }
  | { readonly kind: 'schema'; readonly key: string; readonly version: string };

export type TypeRefResult =
  | { ok: true; type: TypeRef }
  | { ok: false; code: 'INVALID_ENUM_VALUE' | 'INVALID_VERSIONED_REF' | 'LIMIT_EXCEEDED' };

const SCALARS: ReadonlySet<string> = new Set(SCALAR_TYPE_NAMES);

function parseBase(text: string): TypeRefResult {
  if (SCALARS.has(text)) return { ok: true, type: { kind: text as ScalarTypeName } };
  if (text === 'nullable_boolean') return { ok: true, type: { kind: 'boolean', nullable: true } };
  if (text === 'array_of_string') {
    return { ok: true, type: { kind: 'array', items: { kind: 'string' } } };
  }
  if (text.startsWith('schema:')) {
    const ref = parseVersionedRef(text, ['schema']);
    return ref.ok
      ? { ok: true, type: { kind: 'schema', key: ref.ref.key, version: ref.ref.version } }
      : { ok: false, code: 'INVALID_VERSIONED_REF' };
  }
  return { ok: false, code: 'INVALID_ENUM_VALUE' };
}

/** Parses a TypeRef string; `array<…>` wrappers are peeled iteratively. */
export function parseTypeRef(text: string): TypeRefResult {
  let rest = text;
  let depth = 0;
  while (rest.startsWith('array<') && rest.endsWith('>')) {
    rest = rest.slice('array<'.length, -1);
    depth += 1;
  }
  if (depth > MAX_ARRAY_NESTING) return { ok: false, code: 'LIMIT_EXCEEDED' };
  const base = parseBase(rest);
  if (!base.ok) return base;
  let type = base.type;
  for (let level = 0; level < depth; level += 1) type = { kind: 'array', items: type };
  return { ok: true, type };
}

/** The normalized spelling: shorthands expanded, nullability left to the declaration. */
export function formatTypeRef(type: TypeRef): string {
  if (type.kind === 'array') return `array<${formatTypeRef(type.items)}>`;
  if (type.kind === 'schema') return `schema:${type.key}@${type.version}`;
  return type.kind;
}

/** The element type under all `array<…>` wrappers. */
export function innermostType(type: TypeRef): TypeRef {
  let current = type;
  while (current.kind === 'array') current = current.items;
  return current;
}

const TYPE_HINT = `${SCALAR_TYPE_NAMES.join(', ')}, ${TYPE_SHORTHANDS.join(', ')}, array<…> or schema:<key>@<version>`;

export const TypeRefSchema = z.string().check(
  z.superRefine<string>((value, ctx) => {
    const result = parseTypeRef(value);
    if (result.ok) return;
    const message =
      result.code === 'LIMIT_EXCEEDED'
        ? `array<…> nests at most ${String(MAX_ARRAY_NESTING)} levels.`
        : `"${value}" is not a type: use ${TYPE_HINT}.`;
    addPdlIssue(ctx, result.code, message);
  }),
);

/** Enum values: 1–200 unique tokens. */
export const ENUM_VALUE_PATTERN = /^[A-Za-z][A-Za-z0-9_]{0,63}$/;
export const ENUM_VALUES_MAX = 200;

export const EnumValuesSchema = z
  .array(
    z.string().check(
      z.superRefine<string>((value, ctx) => {
        if (!ENUM_VALUE_PATTERN.test(value)) {
          addPdlIssue(ctx, 'INVALID_IDENTIFIER', `"${value}" is not an enum token.`);
        }
      }),
    ),
  )
  .min(1)
  .max(ENUM_VALUES_MAX);

/** Inline object field (§4.1.3). */
export type FieldDecl = {
  type: string;
  nullable?: boolean | undefined;
  required?: boolean | undefined;
  values?: string[] | undefined;
  label?: string | undefined;
  fields?: Record<string, FieldDecl> | undefined;
};

/** The parts of a declaration that give a value its type. */
export type TypedDecl = Pick<FieldDecl, 'type' | 'nullable' | 'values' | 'fields'>;

export const DECIMAL_PATTERN = /^-?(?:0|[1-9]\d*)(?:\.\d+)?$/;
export const DATETIME_UTC_PATTERN = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,9})?Z$/;

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function objectMatches(value: unknown, fields: Readonly<Record<string, FieldDecl>>): boolean {
  if (!isPlainRecord(value)) return false;
  for (const key of Object.keys(value)) if (!Object.hasOwn(fields, key)) return false;
  return Object.entries(fields).every(([key, field]) =>
    Object.hasOwn(value, key) ? valueMatchesDecl(value[key], field) : field.required !== true,
  );
}

function matches(type: TypeRef, value: unknown, decl: TypedDecl): boolean {
  switch (type.kind) {
    case 'string':
      return typeof value === 'string';
    case 'boolean':
      return typeof value === 'boolean';
    case 'integer':
      return Number.isSafeInteger(value);
    case 'decimal':
      return typeof value === 'string' && DECIMAL_PATTERN.test(value);
    case 'datetime_utc':
      return typeof value === 'string' && DATETIME_UTC_PATTERN.test(value);
    case 'duration':
      return typeof value === 'string' && ISO_DURATION_PATTERN.test(value);
    case 'enum':
      return typeof value === 'string' && (decl.values ?? []).includes(value);
    case 'object':
      return objectMatches(value, decl.fields ?? {});
    case 'array':
      return Array.isArray(value) && value.every((item) => matches(type.items, item, decl));
    case 'schema':
      // Resolved against the imported schema by the type checker.
      return true;
  }
}

/** Whether a JSON value conforms to a declaration (defaults, initial values). */
export function valueMatchesDecl(value: unknown, decl: TypedDecl): boolean {
  const parsed = parseTypeRef(decl.type);
  if (!parsed.ok) return false;
  if (value === null)
    return (
      decl.nullable === true || (parsed.type.kind === 'boolean' && parsed.type.nullable === true)
    );
  return matches(parsed.type, value, decl);
}

/**
 * Cross-field rules of a typed declaration: `values` iff the element type is `enum`, `fields`
 * iff it is `object`, unique enum values, and `valueKey` (a default or initial value) conforming.
 */
export function checkTypedDecl(
  decl: TypedDecl & Readonly<Record<string, unknown>>,
  ctx: core.$RefinementCtx,
  valueKey?: string,
): void {
  const parsed = parseTypeRef(decl.type);
  if (!parsed.ok) return;
  const element = innermostType(parsed.type).kind;
  if (element === 'enum' && decl.values === undefined) {
    addPdlIssue(ctx, 'REQUIRED_FIELD_MISSING', 'An enum type needs "values".', ['values']);
  }
  if (element !== 'enum' && decl.values !== undefined) {
    addPdlIssue(ctx, 'INVALID_FIELD_TYPE', '"values" applies only to enum types.', ['values'], {
      expected: 'no "values" (the type is not enum)',
    });
  }
  if (element === 'object' && decl.fields === undefined) {
    addPdlIssue(ctx, 'REQUIRED_FIELD_MISSING', 'An object type needs "fields".', ['fields']);
  }
  if (element !== 'object' && decl.fields !== undefined) {
    addPdlIssue(ctx, 'INVALID_FIELD_TYPE', '"fields" applies only to object types.', ['fields'], {
      expected: 'no "fields" (the type is not object)',
    });
  }
  const seen = new Set<string>();
  decl.values?.forEach((value, index) => {
    if (seen.has(value)) {
      addPdlIssue(ctx, 'DUPLICATE_IDENTIFIER', `"${value}" is listed twice.`, ['values', index], {
        id: value,
        namespace: 'values',
      });
    }
    seen.add(value);
  });
  if (valueKey !== undefined && Object.hasOwn(decl, valueKey)) {
    if (!valueMatchesDecl(decl[valueKey], decl)) {
      addPdlIssue(
        ctx,
        'INVALID_FIELD_TYPE',
        `"${valueKey}" does not match type ${decl.type}.`,
        [valueKey],
        { expected: `a value of type ${decl.type}` },
      );
    }
  }
}

export const FieldDeclSchema: z.ZodType<FieldDecl> = closedObject({
  type: TypeRefSchema,
  nullable: z.boolean().optional(),
  required: z.boolean().optional(),
  values: EnumValuesSchema.optional(),
  label: LabelSchema.optional(),
  fields: z.lazy(() => idRecord(FieldDeclSchema, DOCUMENT_LIMITS.fieldsPerForm)).optional(),
}).check(
  z.superRefine((decl, ctx) => {
    checkTypedDecl(decl, ctx);
  }),
);

/** Inline `fields` of an object-typed declaration. */
export const FieldsSchema = idRecord(FieldDeclSchema, DOCUMENT_LIMITS.fieldsPerForm);
