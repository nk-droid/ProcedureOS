/**
 * Keys that could reach an object prototype if a consumer ever copied parsed data into a plain
 * object. They are rejected anywhere in a document with `FORBIDDEN_KEY` (S06-DR-003,
 * NFR-SEC-006); parsed mappings are null-prototype objects as well.
 */
export const FORBIDDEN_KEYS: ReadonlySet<string> = new Set([
  '__proto__',
  'constructor',
  'prototype',
]);

export function isForbiddenKey(key: string): boolean {
  return FORBIDDEN_KEYS.has(key);
}
