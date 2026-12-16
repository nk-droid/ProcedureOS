import { parseSemver } from './semver.js';

/**
 * References between PDL documents and registries (S06-DR-011). Versioned refs pin content:
 * `kind:key@x.y.z`. Key refs name tenant configuration: `role-mapping:<key>`,
 * `source-clause:<anchor>`, `config:<key>`. Malformed refs are `INVALID_VERSIONED_REF`.
 */

export const VERSIONED_REF_KINDS = [
  'schema',
  'evidence',
  'action',
  'adapter',
  'form',
  'procedure',
  'context-contract',
  'template',
] as const;
export type VersionedRefKind = (typeof VERSIONED_REF_KINDS)[number];

export const KEY_REF_KINDS = ['role-mapping', 'source-clause', 'config'] as const;
export type KeyRefKind = (typeof KEY_REF_KINDS)[number];

export const VERSIONED_REF_KEY_PATTERN = /^[a-z][a-zA-Z0-9._-]{0,127}$/;
export const KEY_REF_KEY_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/;

export type VersionedRef = {
  readonly kind: VersionedRefKind;
  readonly key: string;
  readonly version: string;
};
export type KeyRef = { readonly kind: KeyRefKind; readonly key: string };

/** Why a ref was rejected; every reason maps to the `INVALID_VERSIONED_REF` diagnostic. */
export type RefFailureReason = 'SYNTAX' | 'KIND' | 'KIND_NOT_ALLOWED' | 'KEY' | 'VERSION';
export type RefResult<T> = { ok: true; ref: T } | { ok: false; reason: RefFailureReason };

const VERSIONED_KINDS: ReadonlySet<string> = new Set(VERSIONED_REF_KINDS);
const KEY_KINDS: ReadonlySet<string> = new Set(KEY_REF_KINDS);

function splitKind(value: string): [string, string] | null {
  const colon = value.indexOf(':');
  return colon <= 0 ? null : [value.slice(0, colon), value.slice(colon + 1)];
}

/** Parses `kind:key@version`; `allowed` narrows the kinds a field accepts. */
export function parseVersionedRef(
  value: string,
  allowed: readonly VersionedRefKind[] = VERSIONED_REF_KINDS,
): RefResult<VersionedRef> {
  const parts = splitKind(value);
  if (parts === null) return { ok: false, reason: 'SYNTAX' };
  const [kind, rest] = parts;
  if (!VERSIONED_KINDS.has(kind)) return { ok: false, reason: 'KIND' };
  if (!(allowed as readonly string[]).includes(kind)) {
    return { ok: false, reason: 'KIND_NOT_ALLOWED' };
  }
  const at = rest.lastIndexOf('@');
  if (at === -1) return { ok: false, reason: 'SYNTAX' };
  const key = rest.slice(0, at);
  const version = rest.slice(at + 1);
  if (!VERSIONED_REF_KEY_PATTERN.test(key)) return { ok: false, reason: 'KEY' };
  if (parseSemver(version) === null) return { ok: false, reason: 'VERSION' };
  return { ok: true, ref: { kind: kind as VersionedRefKind, key, version } };
}

/** Parses `kind:key` for tenant-configuration refs; the key may itself contain `:`. */
export function parseKeyRef(
  value: string,
  allowed: readonly KeyRefKind[] = KEY_REF_KINDS,
): RefResult<KeyRef> {
  const parts = splitKind(value);
  if (parts === null) return { ok: false, reason: 'SYNTAX' };
  const [kind, key] = parts;
  if (!KEY_KINDS.has(kind)) return { ok: false, reason: 'KIND' };
  if (!(allowed as readonly string[]).includes(kind)) {
    return { ok: false, reason: 'KIND_NOT_ALLOWED' };
  }
  if (!KEY_REF_KEY_PATTERN.test(key)) return { ok: false, reason: 'KEY' };
  return { ok: true, ref: { kind: kind as KeyRefKind, key } };
}

export function formatVersionedRef(ref: VersionedRef): string {
  return `${ref.kind}:${ref.key}@${ref.version}`;
}

export function formatKeyRef(ref: KeyRef): string {
  return `${ref.kind}:${ref.key}`;
}
