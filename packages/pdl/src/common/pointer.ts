/**
 * RFC 6901 JSON Pointers, the location key of source maps and diagnostics (S06-DR-004). The
 * document root is the empty pointer `""`; `~` and `/` inside a token escape as `~0` and `~1`.
 */

export const ROOT_POINTER = '';

/** A syntactically valid pointer: empty, or `/`-separated tokens with only `~0`/`~1` escapes. */
export const POINTER_PATTERN = /^(?:\/(?:[^~/]|~[01])*)*$/;

export function isPointer(value: string): boolean {
  return POINTER_PATTERN.test(value);
}

export function escapePointerToken(token: string): string {
  return token.replaceAll('~', '~0').replaceAll('/', '~1');
}

/** RFC 6901 §4: `~1` is decoded before `~0`, so `~01` stays the literal `~1`. */
export function unescapePointerToken(token: string): string {
  return token.replaceAll('~1', '/').replaceAll('~0', '~');
}

/** Appends one member name or array index to `pointer`. */
export function appendPointer(pointer: string, token: string | number): string {
  return `${pointer}/${typeof token === 'number' ? String(token) : escapePointerToken(token)}`;
}

export function formatPointer(tokens: readonly (string | number)[]): string {
  let pointer = ROOT_POINTER;
  for (const token of tokens) pointer = appendPointer(pointer, token);
  return pointer;
}

/** Decodes `pointer` into its unescaped tokens; `null` when it is not a valid pointer. */
export function parsePointer(pointer: string): string[] | null {
  if (!isPointer(pointer)) return null;
  return pointer === ROOT_POINTER ? [] : pointer.slice(1).split('/').map(unescapePointerToken);
}

/** The pointer one level up, or `null` for the root. */
export function parentPointer(pointer: string): string | null {
  return pointer === ROOT_POINTER ? null : pointer.slice(0, pointer.lastIndexOf('/'));
}
