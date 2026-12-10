/**
 * RFC 8785 JSON Canonicalization Scheme (S02-DR-115, T02-002). Deterministic content identity for
 * idempotency hashes, audit `event_hash`, compiler artifacts and evidence.
 *
 * Strings and numbers use the ECMAScript `JSON.stringify` serialization, which RFC 8785 adopts;
 * object keys are sorted by UTF-16 code units. Anything that is not plain JSON data throws rather
 * than being silently dropped or coerced.
 */

export type JsonValue =
  null | boolean | number | string | JsonValue[] | { [key: string]: JsonValue };

/** Container nesting limit, aligned with the request limit in S02-DR-141. */
export const CANONICAL_JSON_MAX_DEPTH = 32;

export type CanonicalJsonFailure =
  | 'UNDEFINED'
  | 'FUNCTION'
  | 'SYMBOL'
  | 'BIGINT'
  | 'NON_FINITE_NUMBER'
  | 'LONE_SURROGATE'
  | 'NON_PLAIN_OBJECT'
  | 'MAX_DEPTH';

export class CanonicalJsonError extends Error {
  readonly reason: CanonicalJsonFailure;
  /** JSONPath-style location of the offending value, e.g. `$.steps[2].title`. */
  readonly path: string;

  constructor(reason: CanonicalJsonFailure, path: string) {
    super(`Cannot canonicalize ${path}: ${reason}`);
    this.name = 'CanonicalJsonError';
    this.reason = reason;
    this.path = path;
  }
}

const LONE_SURROGATE = /\p{Cs}/u;

/** Serializes `value` to its RFC 8785 canonical form. Throws `CanonicalJsonError`. */
export function canonicalize(value: unknown): string {
  return serialize(value, '$', 0);
}

function serialize(value: unknown, path: string, depth: number): string {
  switch (typeof value) {
    case 'string':
      return serializeString(value, path);
    case 'number':
      if (!Number.isFinite(value)) throw new CanonicalJsonError('NON_FINITE_NUMBER', path);
      return JSON.stringify(value);
    case 'boolean':
      return value ? 'true' : 'false';
    case 'undefined':
      throw new CanonicalJsonError('UNDEFINED', path);
    case 'function':
      throw new CanonicalJsonError('FUNCTION', path);
    case 'symbol':
      throw new CanonicalJsonError('SYMBOL', path);
    case 'bigint':
      throw new CanonicalJsonError('BIGINT', path);
    case 'object':
      break;
  }
  if (value === null) return 'null';
  if (depth >= CANONICAL_JSON_MAX_DEPTH) throw new CanonicalJsonError('MAX_DEPTH', path);

  if (Array.isArray(value)) {
    const items: string[] = [];
    for (let i = 0; i < value.length; i++) {
      items.push(serialize(value[i], `${path}[${String(i)}]`, depth + 1));
    }
    return `[${items.join(',')}]`;
  }

  const proto: unknown = Object.getPrototypeOf(value);
  if (proto !== Object.prototype && proto !== null) {
    throw new CanonicalJsonError('NON_PLAIN_OBJECT', path);
  }
  if (Object.getOwnPropertySymbols(value).length > 0) {
    throw new CanonicalJsonError('SYMBOL', path);
  }
  const record = value as Record<string, unknown>;
  // Default sort compares UTF-16 code units, which is the order RFC 8785 §3.2.3 requires.
  const keys = Object.keys(record).sort();
  const members: string[] = [];
  for (const key of keys) {
    const memberPath = `${path}.${key}`;
    members.push(
      `${serializeString(key, memberPath)}:${serialize(record[key], memberPath, depth + 1)}`,
    );
  }
  return `{${members.join(',')}}`;
}

function serializeString(value: string, path: string): string {
  if (LONE_SURROGATE.test(value)) throw new CanonicalJsonError('LONE_SURROGATE', path);
  return JSON.stringify(value);
}
