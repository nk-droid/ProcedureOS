/**
 * Values at a contract field path (V1 `EVIDENCE_FIELD_PATH_PATTERN`): a field, a path into a
 * `json` field (`window.until`), and `[]` for every item of an array (`documents[].expiryDate`).
 * A step that finds nothing yields `undefined` in its place, so a rule over every item sees the
 * item that lacks the value (and fails closed) instead of skipping it. Pure.
 */
export function valuesAt(fields: Readonly<Record<string, unknown>>, path: string): unknown[] {
  let current: unknown[] = [fields];
  for (const segment of path.split('.')) {
    const many = segment.endsWith('[]');
    const key = many ? segment.slice(0, -2) : segment;
    current = current.flatMap((value): unknown[] => {
      const inner =
        typeof value === 'object' &&
        value !== null &&
        !Array.isArray(value) &&
        Object.hasOwn(value, key)
          ? (value as Record<string, unknown>)[key]
          : undefined;
      if (!many) return [inner];
      return Array.isArray(inner) ? (inner as unknown[]) : [undefined];
    });
  }
  return current;
}
