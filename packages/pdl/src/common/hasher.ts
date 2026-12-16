import {
  CANONICAL_JSON_MAX_DEPTH,
  CanonicalJsonError,
  canonicalize as canonicalizeIf03,
  sha256Canonical as sha256CanonicalIf03,
  sha256Of,
  type Sha256,
} from '@procedureos/contracts';
import { PARSE_LIMITS } from './limits.js';

/**
 * Content hashing for every S06 stage (D-08, S06-DR-056): `sha256:<64 lowercase hex>` over RFC
 * 8785 canonical JSON. A `Hasher` is injected so Node and browser builds hash identically
 * (S06-DR-073, requirements A-04).
 *
 * IF-03 (`@procedureos/contracts`) is browser-safe (pure TypeScript over `@noble/hashes`), but its
 * canonicalizer stops at 32 levels of nesting while a parsed PDL document may nest 64 levels
 * (S06-DR-002). `pdlHasher` therefore canonicalizes with the same algorithm up to the PDL depth
 * limit and hashes through IF-03 `sha256Of`; `if03Hasher` binds IF-03 unchanged. The parity tests
 * in `test/common/hasher.test.ts` prove both produce identical output.
 */
export type Hasher = {
  /** Implementation label for diagnostics and tests; never part of a hash. */
  readonly id: string;
  /** Canonical JSON text. Throws `CanonicalJsonError` for anything that is not plain JSON. */
  readonly canonicalize: (value: unknown) => string;
  /** Hash of the UTF-8 encoding of `text`. */
  readonly hashText: (text: string) => Sha256;
  /** Hash of `canonicalize(value)`. */
  readonly hashCanonical: (value: unknown) => Sha256;
};

/** IF-03 unchanged: values may nest at most `CANONICAL_JSON_MAX_DEPTH` (32) levels. */
export const if03Hasher: Hasher = {
  id: 'if03',
  canonicalize: canonicalizeIf03,
  hashText: sha256Of,
  hashCanonical: sha256CanonicalIf03,
};

/** Container nesting accepted by `pdlHasher`: every document the parser accepts. */
export const PDL_CANONICAL_MAX_DEPTH = Math.max(PARSE_LIMITS.maxDepth, CANONICAL_JSON_MAX_DEPTH);

const LONE_SURROGATE = /\p{Cs}/u;

/**
 * RFC 8785 canonical JSON, byte-identical to IF-03 `canonicalize` (same failure reasons and
 * paths) except for the depth limit. Accepts null-prototype objects, which the parser produces.
 */
export function canonicalizePdl(value: unknown, maxDepth = PDL_CANONICAL_MAX_DEPTH): string {
  return serialize(value, '$', 0, maxDepth);
}

function serialize(value: unknown, path: string, depth: number, maxDepth: number): string {
  switch (typeof value) {
    case 'string':
      return serializeString(value, path);
    case 'number':
      if (!Number.isFinite(value)) throw new CanonicalJsonError('NON_FINITE_NUMBER', path);
      // ECMAScript Number::toString, which RFC 8785 §3.2.2.3 adopts.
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
  if (depth >= maxDepth) throw new CanonicalJsonError('MAX_DEPTH', path);

  if (Array.isArray(value)) {
    const items: string[] = [];
    for (let i = 0; i < value.length; i++) {
      items.push(serialize(value[i], `${path}[${String(i)}]`, depth + 1, maxDepth));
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
  // Array.prototype.sort compares UTF-16 code units: the order RFC 8785 §3.2.3 requires.
  const keys = Object.keys(record).sort();
  const members: string[] = [];
  for (const key of keys) {
    const memberPath = `${path}.${key}`;
    members.push(
      `${serializeString(key, memberPath)}:${serialize(record[key], memberPath, depth + 1, maxDepth)}`,
    );
  }
  return `{${members.join(',')}}`;
}

function serializeString(value: string, path: string): string {
  if (LONE_SURROGATE.test(value)) throw new CanonicalJsonError('LONE_SURROGATE', path);
  return JSON.stringify(value);
}

/** Default hasher for PDL: depth up to the parse limit, digest through IF-03. */
export const pdlHasher: Hasher = {
  id: 'pdl',
  canonicalize: (value) => canonicalizePdl(value),
  hashText: sha256Of,
  hashCanonical: (value) => sha256Of(canonicalizePdl(value)),
};

export const defaultHasher: Hasher = pdlHasher;
