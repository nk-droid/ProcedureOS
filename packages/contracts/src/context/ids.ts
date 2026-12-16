import { z } from 'zod';
import { ID_REGEX } from '../ids.js';
import type { ParseResult, PrefixedId } from '../ids.js';
import { zId } from '../validation/index.js';

/**
 * Context engine identifiers and reference grammars (S05 design §3, §4.2; T05-004). IDs use the
 * IF-03 `<prefix>_<ULID>` helpers; the reference grammars are S05-DR-002 (canonical keys) and
 * S05-DR-049 (versioned refs).
 */

/** `context_contracts.id`. */
export type CctId = PrefixedId<'cct'>;
/** `fact_schemas.id`. */
export type FscId = PrefixedId<'fsc'>;
/** `subject_mappings.id` (one row per mapping version). */
export type SmpId = PrefixedId<'smp'>;
/** `context_objects.id`. */
export type CobId = PrefixedId<'cob'>;
/** `context_edges.id`. */
export type CedId = PrefixedId<'ced'>;
/** `context_facts.id`. */
export type CfaId = PrefixedId<'cfa'>;
/** `context_snapshots.id`. */
export type CssId = PrefixedId<'css'>;
/** `context_refresh_jobs.id`. */
export type CrjId = PrefixedId<'crj'>;

export const zCctId = zId('cct');
export const zFscId = zId('fsc');
export const zSmpId = zId('smp');
export const zCobId = zId('cob');
export const zCedId = zId('ced');
export const zCfaId = zId('cfa');
export const zCssId = zId('css');
export const zCrjId = zId('crj');

// ---------------------------------------------------------------------------------------------
// Versioned references (S05-DR-049)

/** The reference kinds of the context registry. */
export const CONTEXT_REF_KINDS = [
  'schema',
  'adapter',
  'context-contract',
  'profile',
  'graph-query',
] as const;
export type ContextRefKind = (typeof CONTEXT_REF_KINDS)[number];

/**
 * S05-DR-049, verbatim: `<kind>:<key>@<major>.<minor>.<patch>`. Narrower than the S00 §8.11
 * `VERSIONED_REF_PATTERN`: five kinds only, and keys of lowercase letters, digits, `.` and `-`.
 */
export const CONTEXT_VERSIONED_REF_PATTERN =
  /^(schema|adapter|context-contract|profile|graph-query):[a-z0-9][a-z0-9.-]{0,80}@\d+\.\d+\.\d+$/;

/** A reference such as `schema:scoped-quality-context@1.0.0`. */
export type ContextVersionedRef = string & { readonly __brand: 'ContextVersionedRef' };

/** The longest reference the grammar admits: `context-contract:` + 81 + `@` + three numbers. */
const MAX_REF_LENGTH = 160;

export type ContextRefParts = {
  readonly kind: ContextRefKind;
  readonly key: string;
  readonly version: string;
};

export function parseContextRef(
  value: string,
  expected?: ContextRefKind,
): ParseResult<ContextRefParts, 'MALFORMED' | 'WRONG_KIND'> {
  if (value.length > MAX_REF_LENGTH || !CONTEXT_VERSIONED_REF_PATTERN.test(value)) {
    return { ok: false, reason: 'MALFORMED' };
  }
  const colon = value.indexOf(':');
  const at = value.lastIndexOf('@');
  const kind = value.slice(0, colon) as ContextRefKind;
  if (expected !== undefined && kind !== expected) return { ok: false, reason: 'WRONG_KIND' };
  return {
    ok: true,
    value: { kind, key: value.slice(colon + 1, at), version: value.slice(at + 1) },
  };
}

/** `<kind>:<key>@<version>`; throws when the result is not a valid reference. */
export function contextRef(
  kind: ContextRefKind,
  key: string,
  version: string,
): ContextVersionedRef {
  const ref = `${kind}:${key}@${version}`;
  if (!parseContextRef(ref).ok) throw new RangeError(`Not a context reference: ${ref}`);
  return ref as ContextVersionedRef;
}

/** A context reference, optionally of one kind. */
export function zContextRef(kind?: ContextRefKind) {
  return z
    .string()
    .max(MAX_REF_LENGTH)
    .refine(
      (value) => parseContextRef(value, kind).ok,
      kind === undefined ? 'Expected a context reference' : `Expected a ${kind}: reference`,
    ) as unknown as z.ZodType<ContextVersionedRef, string>;
}

/** Strict `major.minor.patch` without leading zeros. */
export const SEMVER_PATTERN = /^(0|[1-9]\d{0,8})\.(0|[1-9]\d{0,8})\.(0|[1-9]\d{0,8})$/;
export type SemVer = string & { readonly __brand: 'SemVer' };
export const zSemVer = z.string().max(32).regex(SEMVER_PATTERN) as unknown as z.ZodType<
  SemVer,
  string
>;

/** Domain field mapping tables supplied by a profile: `fm:<register>@x.y.z` (design §5.6). */
export const FIELD_MAPPING_REF_PATTERN = /^fm:[a-z0-9][a-z0-9.-]{0,80}@\d+\.\d+\.\d+$/;
export const zFieldMappingRef = z.string().max(120).regex(FIELD_MAPPING_REF_PATTERN);

/** Registered JQL templates: `jql:<name>@x.y.z` (S05-DR-071; templates are profile data). */
export const JQL_TEMPLATE_REF_PATTERN = /^jql:[a-z0-9][a-z0-9.-]{0,80}@\d+\.\d+\.\d+$/;
export const zJqlTemplateRef = z.string().max(120).regex(JQL_TEMPLATE_REF_PATTERN);

/** Logical source keys of a contract, e.g. `qualityFindingRegister` (lowerCamel). */
export const SOURCE_KEY_PATTERN = /^[a-z][a-zA-Z0-9]{0,63}$/;
export const zSourceKey = z.string().max(64).regex(SOURCE_KEY_PATTERN);

/** Fact and fact-field names, e.g. `qualityContext`, `applicableUnresolvedFinding`. */
export const FACT_NAME_PATTERN = /^[a-z][a-zA-Z0-9]{0,63}$/;
export const zFactName = z.string().max(64).regex(FACT_NAME_PATTERN);

// ---------------------------------------------------------------------------------------------
// Canonical keys (S05-DR-002). Jira issue keys and display names are never identity.

const DIGITS = '[0-9]{1,20}';
const ATLASSIAN_ID = '[A-Za-z0-9][A-Za-z0-9:_-]{0,127}';
/** `canonical:<KIND>:<id>`: ids ≤ 128 characters; `COMPONENT_REVISION` uses `<component>/<rev>`. */
const CANONICAL_ID = '[A-Za-z0-9][A-Za-z0-9._/-]{0,127}';
const CANONICAL_KIND_ALTERNATION =
  'SUPPLIER|SUPPLIER_SITE|RECEIVING_PLANT|COMPONENT|COMPONENT_REVISION|COMPONENT_FAMILY|MANUFACTURING_PROCESS|SUBJECT';

export const CANONICAL_KEY_PATTERN = new RegExp(
  '^(?:' +
    [
      `jira:issue:${DIGITS}`,
      `jira:project:${DIGITS}`,
      `confluence:page:${DIGITS}`,
      `confluence:space:${DIGITS}`,
      `atlassian:user:${ATLASSIAN_ID}`,
      `atlassian:team:${ATLASSIAN_ID}`,
      'graph:ari:[A-Za-z0-9:/._-]{1,480}',
      `pos:${ID_REGEX.source.slice(1, -1)}`,
      `canonical:(?:${CANONICAL_KIND_ALTERNATION}):${CANONICAL_ID}`,
    ].join('|') +
    ')$',
);

/** Within the S02-DR-102 event string limit, so keys may travel in events. */
export const CANONICAL_KEY_MAX_LENGTH = 512;

export type CanonicalKey = string & { readonly __brand: 'CanonicalKey' };

export function parseCanonicalKey(value: string): ParseResult<CanonicalKey, 'MALFORMED'> {
  return value.length <= CANONICAL_KEY_MAX_LENGTH && CANONICAL_KEY_PATTERN.test(value)
    ? { ok: true, value: value as CanonicalKey }
    : { ok: false, reason: 'MALFORMED' };
}

export const zCanonicalKey = z
  .string()
  .max(CANONICAL_KEY_MAX_LENGTH)
  .regex(CANONICAL_KEY_PATTERN) as unknown as z.ZodType<CanonicalKey, string>;
