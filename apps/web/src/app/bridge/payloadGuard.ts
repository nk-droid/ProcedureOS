/**
 * Payload guard (S17-DR-007, INV-01): the browser never states who the caller is. Tenant and
 * principal come from the FIT on the server, which also strips these names (S02-DR-008). Checked at
 * the top level of `params`/`payload`, as the server does; an operation whose schema declares such
 * a field (e.g. an assignee `accountId`) lists it in `allow`.
 */
export const FORBIDDEN_PAYLOAD_FIELDS = [
  'tenantId',
  'accountId',
  'principal',
  'role',
  'roles',
  'permission',
  'permissions',
  'cloudId',
] as const;
export type ForbiddenPayloadField = (typeof FORBIDDEN_PAYLOAD_FIELDS)[number];

/** `throw` in development and test builds, `strip` in production. */
export type PayloadGuardMode = 'throw' | 'strip';

export class PayloadGuardError extends Error {
  readonly fields: readonly string[];

  constructor(fields: readonly string[]) {
    super(`Request payload must not contain identity fields: ${fields.join(', ')} (S17-DR-007)`);
    this.name = 'PayloadGuardError';
    this.fields = fields;
  }
}

const FORBIDDEN: ReadonlySet<string> = new Set(FORBIDDEN_PAYLOAD_FIELDS);

/** Returns the payload without forbidden fields (a copy when any were removed). */
export function guardPayload<T extends Record<string, unknown>>(
  payload: T,
  mode: PayloadGuardMode,
  allow: readonly ForbiddenPayloadField[] = [],
): T {
  const found = Object.keys(payload).filter(
    (key) => FORBIDDEN.has(key) && !(allow as readonly string[]).includes(key),
  );
  if (found.length === 0) return payload;
  if (mode === 'throw') throw new PayloadGuardError(found);
  const copy: Record<string, unknown> = { ...payload };
  for (const key of found) Reflect.deleteProperty(copy, key);
  return copy as T;
}
