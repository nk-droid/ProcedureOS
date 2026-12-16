import { parseId, type IdPrefix } from '@procedureos/contracts';
import type { core, ZodType } from 'zod';
import type { PdlDiagnosticCode } from '../common/diagnostic-codes.js';
import { checkIdentifier, isDomain, isExtensionKey, isProcedureKey } from '../common/ids.js';
import { DOCUMENT_LIMITS, EXTENSION_VALUE_MAX_BYTES, utf8ByteLength } from '../common/limits.js';
import {
  parseKeyRef,
  parseVersionedRef,
  type KeyRefKind,
  type VersionedRefKind,
} from '../common/refs.js';
import { parseSemver } from '../common/semver.js';
import { z } from '../common/zod.js';
import { nearestName } from './suggest.js';

/**
 * Building blocks for the PDL schema (S06 design §4.1, T06-005). Every refinement reports its
 * catalogue code in `issue.params.pdlCode`; {@link issueCode} maps the remaining built-in Zod
 * issues. T06-009 turns issues into positioned diagnostics.
 */

/** The issue parameter that carries the catalogue code of a custom issue. */
export const PDL_CODE_PARAM = 'pdlCode';

/** Set to `key` when the issue is about an object key rather than its value. */
export const PDL_PART_PARAM = 'pdlPart';

type Ctx = core.$RefinementCtx;
type Path = readonly PropertyKey[];

/** Adds a custom issue with its catalogue code. `path` is relative to the refined value. */
export function addPdlIssue(
  ctx: Ctx,
  code: PdlDiagnosticCode,
  message: string,
  path: Path = [],
  params: Readonly<Record<string, string | number>> = {},
): void {
  ctx.addIssue({
    code: 'custom',
    message,
    path: [...path],
    params: { ...params, [PDL_CODE_PARAM]: code },
  });
}

/** Runs even when a child already failed, so every problem is reported in one pass. */
const ALWAYS = { when: () => true };

/** A JSON object (any prototype). */
export function isJsonObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

const isRecord = isJsonObject;

/** A string with a format check that reports `code`. */
function formattedString(
  code: PdlDiagnosticCode,
  check: (value: string) => string | null,
  params: Readonly<Record<string, string>> = {},
): z.ZodString {
  return z.string().check(
    z.superRefine<string>((value, ctx) => {
      const problem = check(value);
      if (problem !== null) addPdlIssue(ctx, code, problem, [], params);
    }),
  );
}

/** S06-DR-009 identifier: `^[a-z][a-zA-Z0-9_]{0,63}$`, not a reserved word. */
export const IdSchema = formattedString('INVALID_IDENTIFIER', identifierProblem);

function identifierProblem(value: string): string | null {
  const check = checkIdentifier(value);
  if (check.ok) return null;
  return check.reason === 'RESERVED'
    ? `"${value}" is a reserved word and cannot be an identifier.`
    : `"${value}" is not an identifier: start with a lowercase letter, then letters, digits or _ (at most 64).`;
}

/** S06-DR-010 procedure key. */
export const ProcedureKeySchema = formattedString('INVALID_IDENTIFIER', (value) =>
  isProcedureKey(value) ? null : `"${value}" is not a procedure key such as "quality.release".`,
);

/** S06-DR-010 domain key. */
export const DomainSchema = formattedString('INVALID_IDENTIFIER', (value) =>
  isDomain(value) ? null : `"${value}" is not a domain key such as "manufacturing".`,
);

/** SemVer 2.0.0 without build metadata (S06-DR-010). */
export const SemVerSchema = formattedString(
  'INVALID_FIELD_TYPE',
  (value) => (parseSemver(value) === null ? `"${value}" is not a version such as "1.2.0".` : null),
  { expected: 'a version such as "1.2.0" (no build metadata)' },
);

/** `kind:key@x.y.z` of one of `kinds` (S06-DR-011). */
export function versionedRefSchema(kinds: readonly VersionedRefKind[]): z.ZodString {
  return formattedString('INVALID_VERSIONED_REF', (value) =>
    parseVersionedRef(value, kinds).ok
      ? null
      : `"${value}" is not a reference such as "${kinds[0] ?? 'schema'}:key@1.0.0".`,
  );
}

/** `kind:key` tenant-configuration reference of one of `kinds` (S06-DR-011). */
export function keyRefSchema(kinds: readonly KeyRefKind[]): z.ZodString {
  return formattedString('INVALID_VERSIONED_REF', (value) =>
    parseKeyRef(value, kinds).ok
      ? null
      : `"${value}" is not a reference such as "${kinds[0] ?? 'config'}:key".`,
  );
}

/** A `<prefix>_<ULID>` platform ID (S00 §8.1). */
export function prefixedIdSchema(prefix: IdPrefix): z.ZodString {
  return formattedString(
    'INVALID_FIELD_TYPE',
    (value) => (parseId(value, prefix).ok ? null : `"${value}" is not a ${prefix}_… ID.`),
    { expected: `a ${prefix}_… ID` },
  );
}

/** Labelable text (`LText`, S06-DR-012). */
export const LabelSchema = z.string().max(DOCUMENT_LIMITS.labelChars);

/** Plain-text description (S06-DR-012). */
export const DescriptionSchema = z.string().max(DOCUMENT_LIMITS.descriptionChars);

/** An expression (§4.4); its grammar and limits are checked by the expression stage. */
export const ExprSchema = z.string().min(1);

/** A JSON value as produced by the parser. */
export const JsonSchema = z.unknown();

/** Arrays report `LIMIT_EXCEEDED` past `max` (via {@link issueCode}). */
export function boundedArray<T extends ZodType>(item: T, max: number): z.ZodArray<T> {
  return z.array(item).max(max);
}

/** Reports `DUPLICATE_IDENTIFIER` for every repeat of `key(item)` after the first. */
export function checkUnique<T>(
  ctx: Ctx,
  items: readonly T[],
  key: (item: T) => unknown,
  field: string,
  namespace = field,
): void {
  const seen = new Set<string>();
  items.forEach((item, index) => {
    const id = key(item);
    if (typeof id !== 'string') return;
    if (seen.has(id)) {
      addPdlIssue(
        ctx,
        'DUPLICATE_IDENTIFIER',
        `"${id}" is declared more than once.`,
        [index, field],
        { id, namespace },
      );
    }
    seen.add(id);
  });
}

/** `Record<Id, value>` with at most `max` entries (S06-DR-009, S06-DR-012). */
export function idRecord<T extends ZodType>(value: T, max: number): z.ZodRecord<z.ZodString, T> {
  return z.record(z.string(), value).check(
    z.superRefine<Record<string, unknown>>((record, ctx) => {
      if (!isRecord(record)) return;
      const keys = Object.keys(record);
      for (const key of keys) {
        const problem = identifierProblem(key);
        if (problem !== null) {
          addPdlIssue(ctx, 'INVALID_IDENTIFIER', problem, [key], {
            value: key,
            [PDL_PART_PARAM]: 'key',
          });
        }
      }
      if (keys.length > max) {
        addPdlIssue(ctx, 'LIMIT_EXCEEDED', `At most ${String(max)} entries are allowed.`, [], {
          limit: max,
          subject: 'the number of entries',
        });
      }
    }, ALWAYS),
  );
}

/**
 * The `x-` policy of S06-DR-008: a key outside `shape` is an `UNKNOWN_FIELD` (one issue per key,
 * with the nearest defined key as `suggestion`) unless the object is extensible and the key is an
 * `x-` key, whose value is limited to 64 KiB.
 */
function checkKeys(shape: core.$ZodLooseShape, extensible: boolean) {
  return z.superRefine<Record<string, unknown>>((value, ctx) => {
    if (!isRecord(value)) return;
    for (const key of Object.keys(value)) {
      if (Object.hasOwn(shape, key)) continue;
      if (extensible && isExtensionKey(key)) {
        if (utf8ByteLength(JSON.stringify(value[key])) > EXTENSION_VALUE_MAX_BYTES) {
          addPdlIssue(ctx, 'LIMIT_EXCEEDED', 'An x- value may hold at most 64 KiB.', [key], {
            limit: '64 KiB',
            subject: `"${key}"`,
          });
        }
        continue;
      }
      const suggestion = nearestName(key, Object.keys(shape));
      addPdlIssue(ctx, 'UNKNOWN_FIELD', `"${key}" is not a known field here.`, [key], {
        field: key,
        [PDL_PART_PARAM]: 'key',
        ...(suggestion === undefined ? {} : { suggestion }),
      });
    }
  }, ALWAYS);
}

/**
 * A closed object: every key outside `shape` is an `UNKNOWN_FIELD`. Unknown keys are kept long
 * enough for the check to see them; a successful parse never has any, so the output type is strict.
 */
export function closedObject<S extends core.$ZodLooseShape>(
  shape: S,
): z.ZodObject<S, core.$strict> {
  return z.object(shape).catchall(z.unknown()).check(checkKeys(shape, false));
}

/** An extensible (*ext*) object: `x-` keys are kept in the output; other unknown keys fail. */
export function extensibleObject<S extends core.$ZodLooseShape>(
  shape: S,
): z.ZodObject<S, core.$catchall<z.ZodUnknown>> {
  return z.object(shape).catchall(z.unknown()).check(checkKeys(shape, true));
}

/** The paths an issue points at: one per key for `unrecognized_keys`, else the issue path. */
export function issuePaths(issue: core.$ZodIssue): PropertyKey[][] {
  if (issue.code === 'unrecognized_keys') return issue.keys.map((key) => [...issue.path, key]);
  return [[...issue.path]];
}

export function isMissing(input: unknown, path: readonly PropertyKey[]): boolean {
  let node = input;
  for (let index = 0; index < path.length; index += 1) {
    const segment = path[index];
    if (typeof segment === 'symbol' || node === null || typeof node !== 'object') return false;
    const key = String(segment);
    if (!Object.hasOwn(node, key)) return index === path.length - 1;
    node = (node as Record<string, unknown>)[key];
  }
  return false;
}

/**
 * The catalogue code of a Zod issue raised while validating `input` (T06-009 builds diagnostics
 * on top): custom issues carry theirs; a field absent from its object is
 * `REQUIRED_FIELD_MISSING` (`SCHEMA_VERSION_MISSING` for `schemaVersion`, S06-DR-006).
 */
export function issueCode(issue: core.$ZodIssue, input: unknown): PdlDiagnosticCode {
  const { path } = issue;
  if (path.length === 1 && path[0] === 'schemaVersion') {
    return isMissing(input, path) ? 'SCHEMA_VERSION_MISSING' : 'SCHEMA_VERSION_UNSUPPORTED';
  }
  if (issue.code === 'custom') {
    const code = (issue.params as Record<string, unknown> | undefined)?.[PDL_CODE_PARAM];
    if (typeof code === 'string') return code as PdlDiagnosticCode;
  }
  if ((issue.code === 'invalid_type' || issue.code === 'invalid_union') && isMissing(input, path)) {
    return 'REQUIRED_FIELD_MISSING';
  }
  if (issue.code === 'invalid_union' && issue.errors.length === 0) return 'INVALID_ENUM_VALUE';
  switch (issue.code) {
    case 'invalid_value':
      return 'INVALID_ENUM_VALUE';
    case 'too_big':
      return issue.origin === 'number' || issue.origin === 'bigint'
        ? 'VALUE_OUT_OF_RANGE'
        : 'LIMIT_EXCEEDED';
    case 'too_small':
    case 'not_multiple_of':
      return 'VALUE_OUT_OF_RANGE';
    case 'unrecognized_keys':
      return 'UNKNOWN_FIELD';
    case 'invalid_type':
    case 'invalid_format':
    case 'invalid_union':
    case 'invalid_key':
    case 'invalid_element':
    case 'custom':
      return 'INVALID_FIELD_TYPE';
  }
}
