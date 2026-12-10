import { utf8ToBytes } from '@noble/hashes/utils.js';
import { z } from 'zod';
import { CANONICAL_JSON_MAX_DEPTH, CanonicalJsonError, canonicalize } from '../canonical-json.js';
import type { JsonValue } from '../canonical-json.js';
import { parseId } from '../ids.js';
import type { IdPrefix, PrefixedId } from '../ids.js';
import { parseInstant, parseIsoDuration } from '../time.js';
import type { Instant, IsoDuration } from '../time.js';

/**
 * Boundary validators (S02-DR-142, T02-005), also published as `@procedureos/contracts/validation`.
 * Every helper is bounded, so schemas built from them satisfy `pos/zod-bounded-strings`.
 */

/** Longest prefixed ID: 5-letter prefix + `_` + 26-character ULID. */
const MAX_ID_LENGTH = 32;

/** A `<prefix>_<ULID>` identifier with the given prefix. */
export function zId<P extends IdPrefix>(prefix: P) {
  return z
    .string()
    .max(MAX_ID_LENGTH)
    .refine(
      (value) => parseId(value, prefix).ok,
      `Expected a ${prefix}_ id`,
    ) as unknown as z.ZodType<PrefixedId<P>, string>;
}

/** A prefixed identifier with any registered prefix. */
export const zAnyId = z
  .string()
  .max(MAX_ID_LENGTH)
  .refine((value) => parseId(value).ok, 'Expected a prefixed ULID') as unknown as z.ZodType<
  PrefixedId<IdPrefix>,
  string
>;

export const zInstant = z
  .string()
  .max(24)
  .refine(
    (value) => parseInstant(value).ok,
    'Expected an ISO-8601 UTC instant with milliseconds',
  ) as unknown as z.ZodType<Instant, string>;

export const zIsoDuration = z
  .string()
  .max(64)
  .refine(
    (value) => parseIsoDuration(value).ok,
    'Expected an ISO-8601 duration',
  ) as unknown as z.ZodType<IsoDuration, string>;

/** lowerCamel, snake_case or dot.case keys: `completeStep`, `step_execution`, `pos.x.enabled`. */
export const KEY_PATTERN = /^[a-z][a-zA-Z0-9]*(?:[._:-][a-zA-Z0-9]+)*$/;
export const zKey = z.string().max(128).regex(KEY_PATTERN);

/** `kind:key@major.minor.patch`, e.g. `evidence:scoped-containment@1.0.0` (S00 §8.11). */
export const VERSIONED_REF_PATTERN =
  /^([a-z][a-z0-9-]*):([a-z0-9][a-z0-9._-]*)@(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/;

export function zVersionedRef(kind?: string) {
  return z
    .string()
    .max(200)
    .regex(VERSIONED_REF_PATTERN)
    .refine(
      (value) => kind === undefined || value.startsWith(`${kind}:`),
      `Expected a ${kind ?? ''}: reference`,
    );
}

/** Plain decimal notation only: no exponent, no leading `+`, no redundant leading zeros. */
export const DECIMAL_STRING_PATTERN = /^-?(?:0|[1-9]\d*)(?:\.\d+)?$/;

export function zDecimalString(options: { maxScale?: number } = {}) {
  const { maxScale } = options;
  return z
    .string()
    .max(64)
    .regex(DECIMAL_STRING_PATTERN)
    .refine(
      (value) => maxScale === undefined || (value.split('.')[1]?.length ?? 0) <= maxScale,
      `At most ${String(maxScale)} decimal places`,
    );
}

const LONE_SURROGATE = /\p{Cs}/u;

/** C0 and C1 control characters and DEL, except tab, line feed and carriage return. */
function hasUnsafeControl(value: string): boolean {
  for (let i = 0; i < value.length; i++) {
    const code = value.charCodeAt(i);
    if (code < 0x20 && code !== 0x09 && code !== 0x0a && code !== 0x0d) return true;
    if (code >= 0x7f && code <= 0x9f) return true;
  }
  return false;
}

/**
 * User-entered text: rejects control characters (except `\t\n\r`) and unpaired surrogates, then
 * normalizes to NFC. Length limits are re-checked after normalization, which can lengthen text.
 */
export function zSafeText(max: number, options: { min?: number } = {}) {
  const min = options.min ?? 0;
  return z
    .string()
    .min(min)
    .max(max)
    .refine((value) => !hasUnsafeControl(value), 'Control characters are not allowed')
    .refine((value) => !LONE_SURROGATE.test(value), 'Unpaired surrogates are not allowed')
    .transform((value) => value.normalize('NFC'))
    .pipe(z.string().min(min).max(max));
}

export type HttpsUrlOptions = {
  /**
   * Exact hostnames, or `*.suffix` wildcards that match subdomains only. Unicode (IDN) entries are
   * compared in their punycode form, as the URL parser produces for the request.
   */
  allowedHosts?: readonly string[];
};

const IPV4_LITERAL = /^\d{1,3}(?:\.\d{1,3}){3}$/;
/** Names that only resolve on private networks. */
const PRIVATE_SUFFIXES = [
  '.localhost',
  '.local',
  '.localdomain',
  '.internal',
  '.home.arpa',
  '.lan',
];

/**
 * Outbound URL fields (SSRF defence, S02-DR-142): HTTPS only, no credentials, no IP literals (the
 * WHATWG parser normalizes hex/octal/decimal IPv4 forms first), no localhost or private-use names,
 * and an optional host allow-list. Resolving a name to a private address is checked by the S15
 * gateway at request time.
 */
export function zHttpsUrl(options: HttpsUrlOptions = {}) {
  const allowed = options.allowedHosts?.map(normalizeHostPattern);
  return z
    .string()
    .max(2048)
    .superRefine((value, ctx) => {
      const problem = httpsUrlProblem(value, allowed);
      if (problem !== null) ctx.addIssue({ code: 'custom', message: problem });
    });
}

function httpsUrlProblem(value: string, allowed: readonly string[] | undefined): string | null {
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    return 'Not a valid URL';
  }
  if (url.protocol !== 'https:') return 'Only https URLs are allowed';
  if (url.username !== '' || url.password !== '') return 'Credentials in URLs are not allowed';
  const host = url.hostname.toLowerCase().replace(/\.$/, '');
  if (host.startsWith('[') || IPV4_LITERAL.test(host)) return 'IP address literals are not allowed';
  if (host === 'localhost' || !host.includes('.')) return 'Local hostnames are not allowed';
  if (PRIVATE_SUFFIXES.some((suffix) => host.endsWith(suffix))) {
    return 'Private-network hostnames are not allowed';
  }
  if (allowed !== undefined && !allowed.some((pattern) => hostMatches(host, pattern))) {
    return 'Host is not on the allow-list';
  }
  return null;
}

function normalizeHostPattern(pattern: string): string {
  const wildcard = pattern.startsWith('*.');
  const host = new URL(`https://${wildcard ? pattern.slice(2) : pattern}`).hostname;
  return wildcard ? `*.${host}` : host;
}

function hostMatches(host: string, pattern: string): boolean {
  return pattern.startsWith('*.') ? host.endsWith(pattern.slice(1)) : host === pattern;
}

export type JsonValueOptions = {
  /** Container nesting limit; capped at the canonical-JSON limit of 32. */
  maxDepth?: number;
  /** Limit on the UTF-8 size of the canonical form; default 64 KiB. */
  maxBytes?: number;
};

/**
 * Free-form JSON (S02-DR-142): plain JSON data only (see `canonicalize`), bounded in depth and
 * canonical size, with no `__proto__` or `constructor.prototype` keys.
 */
export function zJsonValue(options: JsonValueOptions = {}) {
  const maxDepth = Math.min(options.maxDepth ?? CANONICAL_JSON_MAX_DEPTH, CANONICAL_JSON_MAX_DEPTH);
  const maxBytes = options.maxBytes ?? 64 * 1024;
  return z.unknown().superRefine((value, ctx) => {
    const problem = jsonValueProblem(value, maxDepth, maxBytes);
    if (problem !== null) ctx.addIssue({ code: 'custom', message: problem });
  }) as unknown as z.ZodType<JsonValue, JsonValue>;
}

function jsonValueProblem(value: unknown, maxDepth: number, maxBytes: number): string | null {
  const structure = structureProblem(value, 0, maxDepth);
  if (structure !== null) return structure;
  let canonical: string;
  try {
    canonical = canonicalize(value);
  } catch (error) {
    if (error instanceof CanonicalJsonError)
      return `Not plain JSON (${error.reason} at ${error.path})`;
    throw error;
  }
  const bytes = utf8ToBytes(canonical).length;
  return bytes <= maxBytes
    ? null
    : `JSON is ${String(bytes)} bytes; the limit is ${String(maxBytes)}`;
}

function structureProblem(value: unknown, depth: number, maxDepth: number): string | null {
  if (value === null || typeof value !== 'object') return null;
  if (depth >= maxDepth) return `JSON is nested deeper than ${String(maxDepth)} levels`;
  for (const key of Object.keys(value)) {
    if (key === '__proto__') return 'Key __proto__ is not allowed';
    const child = (value as Record<string, unknown>)[key];
    if (
      key === 'constructor' &&
      child !== null &&
      typeof child === 'object' &&
      Object.hasOwn(child, 'prototype')
    ) {
      return 'Key constructor.prototype is not allowed';
    }
    const problem = structureProblem(child, depth + 1, maxDepth);
    if (problem !== null) return problem;
  }
  return null;
}
