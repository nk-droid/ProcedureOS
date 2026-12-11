/**
 * Structural limits for request JSON (S02-DR-141): nesting depth, array length, string size and
 * prototype-polluting keys. Runs on the parsed value, before any schema sees it.
 */
export type JsonLimits = {
  /** Nesting depth of objects and arrays; the root container is depth 1. */
  readonly maxDepth: number;
  /** Items per array; a schema may raise it up to {@link JSON_LIMIT_CEILINGS}. */
  readonly maxArrayItems: number;
  /** UTF-8 bytes per string, object keys included. */
  readonly maxStringBytes: number;
};

export const DEFAULT_JSON_LIMITS: JsonLimits = Object.freeze({
  maxDepth: 32,
  maxArrayItems: 1_000,
  maxStringBytes: 64 * 1024,
});

export const JSON_LIMIT_CEILINGS: JsonLimits = Object.freeze({
  maxDepth: 32,
  maxArrayItems: 10_000,
  maxStringBytes: 64 * 1024,
});

export type JsonPath = readonly (string | number)[];

export type JsonViolation = {
  /** Depth → `PAYLOAD_TOO_LARGE`; array or string size → `TOO_BIG`. */
  readonly code: 'PAYLOAD_TOO_LARGE' | 'TOO_BIG' | 'PROTOTYPE_POLLUTION';
  readonly path: JsonPath;
};

/** Clamps schema-requested limits to the ceilings. */
export function jsonLimits(overrides: Partial<JsonLimits> = {}): JsonLimits {
  return {
    maxDepth: Math.min(
      overrides.maxDepth ?? DEFAULT_JSON_LIMITS.maxDepth,
      JSON_LIMIT_CEILINGS.maxDepth,
    ),
    maxArrayItems: Math.min(
      overrides.maxArrayItems ?? DEFAULT_JSON_LIMITS.maxArrayItems,
      JSON_LIMIT_CEILINGS.maxArrayItems,
    ),
    maxStringBytes: Math.min(
      overrides.maxStringBytes ?? DEFAULT_JSON_LIMITS.maxStringBytes,
      JSON_LIMIT_CEILINGS.maxStringBytes,
    ),
  };
}

function tooLong(s: string, maxBytes: number): boolean {
  // A UTF-16 code unit is at most 3 UTF-8 bytes, so short strings need no byte count.
  return s.length * 3 > maxBytes && Buffer.byteLength(s, 'utf8') > maxBytes;
}

const isObject = (v: unknown): v is Record<string, unknown> =>
  typeof v === 'object' && v !== null && !Array.isArray(v);

/**
 * Returns the first violation in document order, or `null`. Iterative, so hostile nesting cannot
 * exhaust the stack. `__proto__` keys and `constructor` objects with a `prototype` key are
 * rejected anywhere (the `secure-json-parse` rules).
 */
export function checkJson(
  value: unknown,
  limits: JsonLimits = DEFAULT_JSON_LIMITS,
): JsonViolation | null {
  const stack: { value: unknown; path: JsonPath; depth: number }[] = [
    { value, path: [], depth: 0 },
  ];
  while (stack.length > 0) {
    const node = stack.pop();
    if (node === undefined) break;
    const { value: v, path, depth } = node;
    if (typeof v === 'string') {
      if (tooLong(v, limits.maxStringBytes)) return { code: 'TOO_BIG', path };
      continue;
    }
    if (typeof v !== 'object' || v === null) continue;
    if (depth + 1 > limits.maxDepth) return { code: 'PAYLOAD_TOO_LARGE', path };
    const children: { value: unknown; path: JsonPath; depth: number }[] = [];
    if (Array.isArray(v)) {
      if (v.length > limits.maxArrayItems) return { code: 'TOO_BIG', path };
      v.forEach((item, index) => {
        children.push({ value: item, path: [...path, index], depth: depth + 1 });
      });
    } else {
      for (const key of Object.keys(v)) {
        const child = (v as Record<string, unknown>)[key];
        if (key === '__proto__') return { code: 'PROTOTYPE_POLLUTION', path: [...path, key] };
        if (key === 'constructor' && isObject(child) && Object.hasOwn(child, 'prototype')) {
          return { code: 'PROTOTYPE_POLLUTION', path: [...path, key] };
        }
        if (tooLong(key, limits.maxStringBytes)) return { code: 'TOO_BIG', path };
        children.push({ value: child, path: [...path, key], depth: depth + 1 });
      }
    }
    // Reverse so the stack visits children in document order.
    for (let i = children.length - 1; i >= 0; i -= 1) {
      const child = children[i];
      if (child !== undefined) stack.push(child);
    }
  }
  return null;
}
