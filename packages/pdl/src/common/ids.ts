/**
 * Identifier grammars for PDL documents (S06-DR-008 … S06-DR-010, S06-DR-034). IDs are stable,
 * case-sensitive and never derived from labels (PDL-005).
 */

/** Node, edge, rule, obligation, variable, input, output, role, form, field, exception, loop IDs. */
export const IDENTIFIER_PATTERN = /^[a-z][a-zA-Z0-9_]{0,63}$/;

/** `ID_STYLE` hint: lowerCamel without underscores. */
export const LOWER_CAMEL_PATTERN = /^[a-z][a-zA-Z0-9]*$/;

/** Procedure `key`: dotted lowercase segments, at most 200 characters (S06-DR-010). */
export const PROCEDURE_KEY_PATTERN = /^[a-z][a-z0-9-]{0,62}(?:\.[a-z][a-z0-9-]{0,62}){0,7}$/;
export const PROCEDURE_KEY_MAX_LENGTH = 200;

export const DOMAIN_PATTERN = /^[a-z][a-z0-9-]{0,63}$/;

/** `x-` extension keys (S06-DR-008); `x-pos-` is reserved for ProcedureOS tooling. */
export const EXTENSION_KEY_PATTERN = /^x-[a-z0-9][a-z0-9-]{0,62}$/;
export const RESERVED_EXTENSION_PREFIX = 'x-pos-';

/** Names that may never be bindings or IDs, whatever their grammar (S06-DR-034). */
export const RESERVED_IDENTIFIERS: ReadonlySet<string> = new Set([
  '__proto__',
  'constructor',
  'prototype',
  'this',
  'self',
  'globalThis',
  'window',
  'process',
  'require',
  'import',
  'function',
  'new',
  'if',
  'then',
  'else',
  'let',
  'return',
]);

export type IdentifierCheck = { ok: true } | { ok: false; reason: 'PATTERN' | 'RESERVED' };

export function checkIdentifier(value: string): IdentifierCheck {
  if (RESERVED_IDENTIFIERS.has(value)) return { ok: false, reason: 'RESERVED' };
  return IDENTIFIER_PATTERN.test(value) ? { ok: true } : { ok: false, reason: 'PATTERN' };
}

export function isIdentifier(value: string): boolean {
  return checkIdentifier(value).ok;
}

export function isLowerCamelIdentifier(value: string): boolean {
  return isIdentifier(value) && LOWER_CAMEL_PATTERN.test(value);
}

export function isProcedureKey(value: string): boolean {
  return value.length <= PROCEDURE_KEY_MAX_LENGTH && PROCEDURE_KEY_PATTERN.test(value);
}

export function isDomain(value: string): boolean {
  return DOMAIN_PATTERN.test(value);
}

export function isExtensionKey(key: string): boolean {
  return EXTENSION_KEY_PATTERN.test(key);
}

export function isReservedExtensionKey(key: string): boolean {
  return isExtensionKey(key) && key.startsWith(RESERVED_EXTENSION_PREFIX);
}
